// Suscripción vista por el propio colegio. Se monta sin el bloqueo de solo lectura:
// un colegio con deuda siempre puede ver sus facturas e informar su pago.
import express, { Router } from 'express';
import { db } from '../config/db.js';
import { requirePermission } from '../middleware/permissions.js';
import { checkIdParam } from '../middleware/validate.js';
import { schoolPlatformPaymentQuerySchema } from '../validation/schemas.js';
import {
  MODULOS, MODULO_LABEL, auditSub, estadoSuscripcion, olvidarEstado, alumnosFacturables, calcularMonto,
  saldoFactura, suscripcionParaSesion,
} from '../utils/suscripciones.js';
import { toCents, detectVoucherType, VOUCHER_MAX_BYTES, VOUCHER_TYPES } from '../utils/pagos.js';
import { FACTURAS_SELECT } from './controllerSuscripciones.js';

const router = Router();
router.param('id', checkIdParam);
const ADMIN = requirePermission('colegio.editar');

// Para el aviso de la barra superior: lo ve cualquier usuario del colegio
router.get('/estado', async (req, res, next) => {
  try {
    olvidarEstado(req.auth.schoolId);
    res.json({ data: await suscripcionParaSesion(req.auth.schoolId) });
  } catch (err) { next(err); }
});

router.get('/', ADMIN, async (req, res, next) => {
  try {
    const schoolId = req.auth.schoolId;
    const estado = await estadoSuscripcion(db, schoolId);
    const sub = (await db.query(
      `SELECT s.status, s.billing_cycle, s.agreed_price, s.grace_days, to_char(s.trial_ends_at, 'YYYY-MM-DD') AS trial_ends_at,
              p.name AS plan_name, p.pricing_type, p.price, p.student_limit, p.modules
         FROM subscriptions s LEFT JOIN plans p ON p.id = s.fk_plan_id WHERE s.fk_school_id = $1`,
      [schoolId],
    )).rows[0] ?? null;
    const alumnos = await alumnosFacturables(db, schoolId);
    const unit = sub?.agreed_price ?? sub?.price;
    const estimado = sub?.pricing_type && unit != null
      ? calcularMonto({ pricingType: sub.pricing_type, unitPrice: unit, students: alumnos, months: 1 })
      : null;
    const facturas = (await db.query(`${FACTURAS_SELECT} WHERE i.fk_school_id = $1 AND i.status <> 'anulada' ORDER BY i.period_start DESC, i.id DESC`, [schoolId])).rows;
    const pagos = (await db.query(
      `SELECT pp.id, pp.fk_invoice_id, i.number AS invoice_number, pp.amount, pp.method, pp.operation_number,
              to_char(pp.paid_at, 'YYYY-MM-DD') AS paid_at, pp.status, pp.reject_reason, pp.voucher_mime IS NOT NULL AS has_voucher, pp.created_at
         FROM platform_payments pp JOIN platform_invoices i ON i.id = pp.fk_invoice_id
        WHERE pp.fk_school_id = $1 ORDER BY pp.created_at DESC`,
      [schoolId],
    )).rows;
    const ajustes = (await db.query(
      `SELECT bank_name, bank_account, bank_cci, account_holder, yape_number, yape_name, instructions FROM platform_settings WHERE id = 1`,
    )).rows[0] ?? {};
    res.json({
      estado,
      plan: sub && {
        ...sub,
        precio_unitario: unit ?? null,
        modulos: MODULOS.map((m) => ({ id: m, label: MODULO_LABEL[m], incluido: estado.modules.includes(m) })),
      },
      alumnos_facturables: alumnos,
      estimado_mensual: estimado,
      sobre_limite: sub?.student_limit != null && alumnos > sub.student_limit,
      facturas,
      pagos,
      datos_pago: ajustes,
    });
  } catch (err) { next(err); }
});

// Informar un pago con su voucher: queda «por validar» hasta que la plataforma lo revise
const rawVoucher = express.raw({ type: VOUCHER_TYPES, limit: VOUCHER_MAX_BYTES });
const readVoucher = (req, res, next) => rawVoucher(req, res, (err) => {
  if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'El voucher no puede pesar más de 2 MB' });
  return next(err);
});

router.post('/facturas/:id/pagos', ADMIN, readVoucher, async (req, res, next) => {
  const client = await db.connect();
  try {
    const parsed = schoolPlatformPaymentQuerySchema.safeParse(req.query);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(415).json({ error: 'Adjunta el voucher: una imagen (PNG, JPG o WebP) o un PDF' });
    const mime = detectVoucherType(req.body);
    if (!mime) return res.status(400).json({ error: 'El voucher debe ser una imagen PNG, JPG o WebP, o un PDF' });
    const q = parsed.data;

    await client.query('BEGIN');
    const f = await saldoFactura(client, req.params.id, { lock: true });
    if (!f || f.fk_school_id !== req.auth.schoolId) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Factura no encontrada' }); }
    if (f.status !== 'pendiente') { await client.query('ROLLBACK'); return res.status(409).json({ error: 'Esta factura ya no está pendiente' }); }
    const enRevision = (await client.query(
      `SELECT COALESCE(SUM(amount), 0)::numeric(10,2) AS s FROM platform_payments WHERE fk_invoice_id = $1 AND status = 'por_validar'`, [f.id],
    )).rows[0].s;
    const disponible = toCents(f.saldo) - toCents(enRevision);
    if (toCents(q.amount) > disponible) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: `El monto supera lo que queda por pagar de la factura (S/ ${(Math.max(0, disponible) / 100).toFixed(2)}, descontando los pagos en revisión)` });
    }
    const { rows } = await client.query(
      `INSERT INTO platform_payments (fk_school_id, fk_invoice_id, amount, method, operation_number, paid_at, voucher, voucher_mime, status, source, registered_by)
       VALUES ($1, $2, $3, $4, $5, COALESCE($6::date, CURRENT_DATE), $7, $8, 'por_validar', 'colegio', $9) RETURNING id`,
      [req.auth.schoolId, f.id, q.amount, q.method, q.operation_number, q.paid_at ?? null, req.body, mime, req.auth.userId],
    );
    await auditSub(client, {
      schoolId: req.auth.schoolId, userId: req.auth.userId, ip: req.ip, action: 'voucher_subido',
      detail: { pago: rows[0].id, factura: f.number, monto: q.amount, metodo: q.method, operacion: q.operation_number },
    });
    await client.query('COMMIT');
    res.status(201).json({ message: 'Recibimos su voucher. Lo validaremos pronto.', id: rows[0].id });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.code === '23505' && String(err.constraint).includes('platform_payments_operation')) {
      return res.status(409).json({ error: 'Ese número de operación ya fue registrado en otro pago' });
    }
    next(err);
  } finally {
    client.release();
  }
});

router.get('/pagos/:id/voucher', ADMIN, async (req, res, next) => {
  try {
    const p = (await db.query(`SELECT voucher, voucher_mime FROM platform_payments WHERE id = $1 AND fk_school_id = $2`, [req.params.id, req.auth.schoolId])).rows[0];
    if (!p?.voucher) return res.status(404).json({ error: 'Este pago no tiene voucher' });
    res.set('Content-Type', p.voucher_mime).set('Cache-Control', 'private, no-store').set('X-Content-Type-Options', 'nosniff').send(p.voucher);
  } catch (err) { next(err); }
});

export default router;
