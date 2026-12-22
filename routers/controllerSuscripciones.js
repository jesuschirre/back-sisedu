// Panel de suscripciones del dueño de la plataforma (solo superadmin; se monta con requireSuperadmin).
import { Router } from 'express';
import { db } from '../config/db.js';
import { validate, checkIdParam } from '../middleware/validate.js';
import {
  platformPlanSchema, changePlanSchema, extendTrialSchema, generateInvoicesSchema, platformPaymentSchema,
  platformSettingsSchema, reasonSchema,
} from '../validation/schemas.js';
import {
  MODULOS, SuscripcionError, auditSub, estadoSuscripcion, olvidarEstado, alumnosFacturables, calcularMonto,
  generarFacturas, saldoFactura, recalcularFactura, codigoFactura,
} from '../utils/suscripciones.js';
import { toCents, fromCents } from '../utils/pagos.js';

const router = Router();
router.param('id', checkIdParam);
router.param('schoolId', checkIdParam);

const DUP_OPERATION = { error: 'Ese número de operación ya fue registrado en otro pago' };

const withTx = async (fn) => {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

const handle = (fn) => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (err instanceof SuscripcionError) return res.status(err.status).json({ error: err.message });
    if (err.code === '23505' && String(err.constraint).includes('platform_payments_operation')) return res.status(409).json(DUP_OPERATION);
    if (err.code === '23505' && String(err.constraint).includes('plans_name')) return res.status(409).json({ error: 'Ya existe un plan con ese nombre' });
    return next(err);
  }
};

const subDe = async (client, schoolId, lock = false) => {
  const s = (await client.query(`SELECT * FROM subscriptions WHERE fk_school_id = $1 ${lock ? 'FOR UPDATE' : ''}`, [schoolId])).rows[0];
  if (!s) throw new SuscripcionError(404, 'Colegio no encontrado');
  return s;
};

// ─── Resumen: colegios, deuda, vencimientos y MRR ────────────────────────────

router.get('/resumen', handle(async (req, res) => {
  const { rows: base } = await db.query(
    `SELECT sc.id AS school_id, sc.name, sc.slug, sc.status AS school_status
       FROM subscriptions s JOIN school sc ON sc.id = s.fk_school_id ORDER BY sc.name`,
  );
  // El estado se calcula (y sincroniza) colegio por colegio, igual que en cada petición del colegio
  for (const b of base) await estadoSuscripcion(db, b.school_id);

  const { rows } = await db.query(
    `SELECT sc.id AS school_id, sc.name, sc.slug, sc.status AS school_status,
            s.status, s.billing_cycle, s.agreed_price, s.grace_days, to_char(s.trial_ends_at, 'YYYY-MM-DD') AS trial_ends_at,
            p.id AS plan_id, p.name AS plan_name, p.pricing_type, p.price, p.student_limit,
            (SELECT COUNT(DISTINCT e.fk_student_id)::int FROM enrollment e
              WHERE e.fk_school_id = sc.id AND LOWER(e.status) = 'activo' AND (e.date IS NULL OR e.date <= CURRENT_DATE)) AS alumnos,
            COALESCE(d.deuda, 0)::numeric(10,2) AS deuda,
            to_char(d.proximo, 'YYYY-MM-DD') AS proximo_vencimiento,
            COALESCE(d.vencidas, 0)::int AS facturas_vencidas
       FROM subscriptions s
       JOIN school sc ON sc.id = s.fk_school_id
       LEFT JOIN plans p ON p.id = s.fk_plan_id
       LEFT JOIN LATERAL (
         SELECT SUM(i.amount - COALESCE(pg.p, 0)) AS deuda, MIN(i.due_date) AS proximo,
                COUNT(*) FILTER (WHERE i.due_date < CURRENT_DATE) AS vencidas
           FROM platform_invoices i
           LEFT JOIN LATERAL (SELECT SUM(amount) AS p FROM platform_payments WHERE fk_invoice_id = i.id AND status = 'aprobado') pg ON true
          WHERE i.fk_school_id = sc.id AND i.status = 'pendiente'
       ) d ON true
      ORDER BY sc.name`,
  );

  let mrr = 0;
  let deuda = 0;
  const porEstado = {};
  const colegios = [];
  for (const r of rows) {
    const e = await estadoSuscripcion(db, r.school_id);
    // MRR: precio mensual de las suscripciones pagadas (activas o en mora), con los alumnos activos de hoy
    let mensual = 0;
    if (r.plan_id && (r.status === 'activa' || r.status === 'vencida')) {
      mensual = toCents(calcularMonto({ pricingType: r.pricing_type, unitPrice: r.agreed_price ?? r.price, students: r.alumnos, months: 1 }));
      mrr += mensual;
    }
    deuda += toCents(r.deuda);
    porEstado[r.status] = (porEstado[r.status] ?? 0) + 1;
    const proximo = r.status === 'prueba' ? r.trial_ends_at : r.proximo_vencimiento;
    colegios.push({
      ...r, acceso: e.acceso, banner: e.banner, mrr: fromCents(mensual), proximo_vencimiento: proximo,
      sobre_limite: r.student_limit != null && r.alumnos > r.student_limit,
    });
  }
  res.json({ mrr: fromCents(mrr), deuda_total: fromCents(deuda), por_estado: porEstado, colegios });
}));

// ─── Planes ──────────────────────────────────────────────────────────────────

router.get('/planes', handle(async (req, res) => {
  const { rows } = await db.query(
    `SELECT p.*, (SELECT COUNT(*)::int FROM subscriptions s WHERE s.fk_plan_id = p.id) AS colegios
       FROM plans p ORDER BY p.active DESC, p.price, p.name`,
  );
  res.json({ data: rows, modulos: MODULOS });
}));

router.post('/planes', validate(platformPlanSchema), handle(async (req, res) => {
  const b = req.body;
  const out = await withTx(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO plans (name, pricing_type, price, student_limit, modules, active) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [b.name, b.pricing_type, b.price, b.student_limit, b.modules, b.active],
    );
    await auditSub(client, { userId: req.auth.userId, ip: req.ip, action: 'plan_creado', detail: { plan: rows[0].id, ...b } });
    return rows[0];
  });
  res.status(201).json({ message: 'Plan creado', id: out.id });
}));

// Editar un plan cambia lo que se cobra desde la próxima factura; las facturas emitidas no cambian.
router.put('/planes/:id', validate(platformPlanSchema), handle(async (req, res) => {
  const b = req.body;
  await withTx(async (client) => {
    const antes = (await client.query(`SELECT * FROM plans WHERE id = $1 FOR UPDATE`, [req.params.id])).rows[0];
    if (!antes) throw new SuscripcionError(404, 'Plan no encontrado');
    await client.query(
      `UPDATE plans SET name = $1, pricing_type = $2, price = $3, student_limit = $4, modules = $5, active = $6 WHERE id = $7`,
      [b.name, b.pricing_type, b.price, b.student_limit, b.modules, b.active, req.params.id],
    );
    await auditSub(client, {
      userId: req.auth.userId, ip: req.ip, action: 'plan_editado',
      detail: { plan: antes.id, antes: { name: antes.name, pricing_type: antes.pricing_type, price: antes.price, student_limit: antes.student_limit, modules: antes.modules, active: antes.active }, despues: b },
    });
  });
  olvidarEstado(null);
  res.json({ message: 'Plan actualizado' });
}));

// ─── Un colegio ──────────────────────────────────────────────────────────────

const PAGOS_SELECT = `
  SELECT pp.id, pp.fk_invoice_id, i.number AS invoice_number, pp.amount, pp.method, pp.operation_number,
         to_char(pp.paid_at, 'YYYY-MM-DD') AS paid_at, pp.status, pp.source, pp.reject_reason, pp.void_reason,
         pp.voucher_mime IS NOT NULL AS has_voucher, pp.created_at, pp.validated_at,
         COALESCE(ur.name, u1.username) AS registered_by_name, COALESCE(uv.name, u2.username) AS validated_by_name, sc.name AS school_name, pp.fk_school_id
    FROM platform_payments pp
    JOIN platform_invoices i ON i.id = pp.fk_invoice_id
    JOIN school sc ON sc.id = pp.fk_school_id
    LEFT JOIN users u1 ON u1.id = pp.registered_by LEFT JOIN people ur ON ur.id = u1.fk_people_id
    LEFT JOIN users u2 ON u2.id = pp.validated_by LEFT JOIN people uv ON uv.id = u2.fk_people_id`;

export const FACTURAS_SELECT = `
  SELECT i.id, i.number, i.plan_name, i.pricing_type, i.billing_cycle,
         to_char(i.period_start, 'YYYY-MM-DD') AS period_start, to_char(i.period_end, 'YYYY-MM-DD') AS period_end,
         to_char(i.cutoff_date, 'YYYY-MM-DD') AS cutoff_date, i.billable_students, i.student_limit, i.unit_price, i.months,
         i.amount, to_char(i.due_date, 'YYYY-MM-DD') AS due_date, i.status, i.void_reason, i.created_at,
         COALESCE(pg.p, 0)::numeric(10,2) AS pagado,
         GREATEST(i.amount - COALESCE(pg.p, 0), 0)::numeric(10,2) AS saldo,
         (i.status = 'pendiente' AND i.due_date < CURRENT_DATE) AS vencida
    FROM platform_invoices i
    LEFT JOIN LATERAL (SELECT SUM(amount) AS p FROM platform_payments WHERE fk_invoice_id = i.id AND status = 'aprobado') pg ON true`;

router.get('/colegios/:schoolId', handle(async (req, res) => {
  const schoolId = Number(req.params.schoolId);
  const school = (await db.query(`SELECT id, name, slug, status, contact_email FROM school WHERE id = $1`, [schoolId])).rows[0];
  if (!school) throw new SuscripcionError(404, 'Colegio no encontrado');
  const estado = await estadoSuscripcion(db, schoolId);
  const sub = (await db.query(
    `SELECT s.id, s.status, s.fk_plan_id, s.billing_cycle, s.agreed_price, s.grace_days, s.status_reason,
            to_char(s.trial_ends_at, 'YYYY-MM-DD') AS trial_ends_at, to_char(s.starts_at, 'YYYY-MM-DD') AS starts_at
       FROM subscriptions s WHERE s.fk_school_id = $1`,
    [schoolId],
  )).rows[0];
  const facturas = (await db.query(`${FACTURAS_SELECT} WHERE i.fk_school_id = $1 ORDER BY i.period_start DESC, i.id DESC`, [schoolId])).rows;
  const pagos = (await db.query(`${PAGOS_SELECT} WHERE pp.fk_school_id = $1 ORDER BY pp.created_at DESC`, [schoolId])).rows;
  const auditoria = (await db.query(
    `SELECT a.id, a.action, a.reason, a.detail, a.created_at, COALESCE(p.name, u.username) AS user_name
       FROM subscription_audit_log a LEFT JOIN users u ON u.id = a.fk_user_id LEFT JOIN people p ON p.id = u.fk_people_id
      WHERE a.fk_school_id = $1 ORDER BY a.created_at DESC, a.id DESC LIMIT 100`,
    [schoolId],
  )).rows;
  res.json({ school, subscription: sub, estado, alumnos: await alumnosFacturables(db, schoolId), facturas, pagos, auditoria });
}));

router.put('/colegios/:schoolId/plan', validate(changePlanSchema), handle(async (req, res) => {
  const schoolId = Number(req.params.schoolId);
  const b = req.body;
  await withTx(async (client) => {
    const antes = await subDe(client, schoolId, true);
    const plan = (await client.query(`SELECT id, name, active FROM plans WHERE id = $1`, [b.fk_plan_id])).rows[0];
    if (!plan) throw new SuscripcionError(400, 'El plan no existe');
    if (!plan.active && plan.id !== antes.fk_plan_id) throw new SuscripcionError(400, 'Ese plan está inactivo');
    // Contratar un plan termina la prueba: pasa a activa (una suspensión o cancelación se mantiene)
    const status = antes.status === 'prueba' || antes.status === 'vencida' ? 'activa' : antes.status;
    await client.query(
      `UPDATE subscriptions SET fk_plan_id = $1, billing_cycle = $2, agreed_price = $3, grace_days = $4,
              starts_at = COALESCE($5::date, starts_at, CURRENT_DATE), status = $6, updated_at = NOW()
        WHERE id = $7`,
      [b.fk_plan_id, b.billing_cycle, b.agreed_price ?? null, b.grace_days, b.starts_at ?? null, status, antes.id],
    );
    await auditSub(client, {
      schoolId, userId: req.auth.userId, ip: req.ip, action: 'plan_cambiado',
      detail: {
        antes: { plan: antes.fk_plan_id, ciclo: antes.billing_cycle, precio_acordado: antes.agreed_price, gracia: antes.grace_days, estado: antes.status },
        despues: { plan: b.fk_plan_id, plan_nombre: plan.name, ciclo: b.billing_cycle, precio_acordado: b.agreed_price ?? null, gracia: b.grace_days, estado: status },
      },
    });
  });
  olvidarEstado(schoolId);
  res.json({ message: 'Plan actualizado' });
}));

router.post('/colegios/:schoolId/extender-prueba', validate(extendTrialSchema), handle(async (req, res) => {
  const schoolId = Number(req.params.schoolId);
  const out = await withTx(async (client) => {
    const s = await subDe(client, schoolId, true);
    if (s.fk_plan_id && s.status !== 'prueba') throw new SuscripcionError(409, 'El colegio ya tiene un plan contratado. Para darle más tiempo, ajusta sus días de gracia.');
    // Se extiende desde el fin actual de la prueba, o desde hoy si ya terminó
    const { rows } = await client.query(
      `UPDATE subscriptions SET trial_ends_at = GREATEST(COALESCE(trial_ends_at, CURRENT_DATE), CURRENT_DATE) + $1::int,
              status = 'prueba', updated_at = NOW()
        WHERE id = $2 RETURNING to_char(trial_ends_at, 'YYYY-MM-DD') AS trial_ends_at`,
      [req.body.dias, s.id],
    );
    await auditSub(client, { schoolId, userId: req.auth.userId, ip: req.ip, action: 'prueba_extendida', detail: { dias: req.body.dias, antes: s.trial_ends_at, hasta: rows[0].trial_ends_at, estado_antes: s.status } });
    return rows[0];
  });
  olvidarEstado(schoolId);
  res.json({ message: `Prueba extendida hasta el ${out.trial_ends_at.split('-').reverse().join('/')}`, ...out });
}));

router.post('/colegios/:schoolId/suspender', validate(reasonSchema), handle(async (req, res) => {
  const schoolId = Number(req.params.schoolId);
  await withTx(async (client) => {
    const s = await subDe(client, schoolId, true);
    if (s.status === 'suspendida') throw new SuscripcionError(409, 'La suscripción ya está suspendida');
    await client.query(`UPDATE subscriptions SET status = 'suspendida', status_reason = $1, updated_at = NOW() WHERE id = $2`, [req.body.reason, s.id]);
    await auditSub(client, { schoolId, userId: req.auth.userId, ip: req.ip, action: 'suspendida', reason: req.body.reason, detail: { estado_antes: s.status } });
  });
  olvidarEstado(schoolId);
  res.json({ message: 'Suscripción suspendida: el colegio queda en solo lectura' });
}));

router.post('/colegios/:schoolId/reactivar', validate(reasonSchema), handle(async (req, res) => {
  const schoolId = Number(req.params.schoolId);
  const out = await withTx(async (client) => {
    const s = await subDe(client, schoolId, true);
    if (s.status !== 'suspendida' && s.status !== 'cancelada' && s.status !== 'vencida') throw new SuscripcionError(409, 'La suscripción no está suspendida');
    // Vuelve a prueba si nunca contrató un plan; si no, a activa (si debe facturas vencidas, el sistema lo recalcula)
    const status = s.fk_plan_id ? 'activa' : 'prueba';
    await client.query(`UPDATE subscriptions SET status = $1, status_reason = NULL, updated_at = NOW() WHERE id = $2`, [status, s.id]);
    await auditSub(client, { schoolId, userId: req.auth.userId, ip: req.ip, action: 'reactivada', reason: req.body.reason, detail: { estado_antes: s.status, estado: status } });
    olvidarEstado(schoolId);
    return estadoSuscripcion(client, schoolId);
  });
  olvidarEstado(schoolId);
  res.json({
    message: out.acceso === 'solo_lectura' ? 'Reactivada, pero sigue en solo lectura porque tiene facturas vencidas fuera de plazo' : 'Suscripción reactivada',
    estado: out,
  });
}));

router.post('/colegios/:schoolId/cancelar', validate(reasonSchema), handle(async (req, res) => {
  const schoolId = Number(req.params.schoolId);
  await withTx(async (client) => {
    const s = await subDe(client, schoolId, true);
    await client.query(`UPDATE subscriptions SET status = 'cancelada', status_reason = $1, updated_at = NOW() WHERE id = $2`, [req.body.reason, s.id]);
    await auditSub(client, { schoolId, userId: req.auth.userId, ip: req.ip, action: 'cancelada', reason: req.body.reason, detail: { estado_antes: s.status } });
  });
  olvidarEstado(schoolId);
  res.json({ message: 'Suscripción cancelada. Los datos se conservan y el colegio queda en solo lectura.' });
}));

// ─── Facturas ────────────────────────────────────────────────────────────────

router.post('/facturas/generar', validate(generateInvoicesSchema), handle(async (req, res) => {
  const out = await withTx((client) => generarFacturas(client, {
    corte: req.body.fecha_corte ?? null, schoolId: req.body.fk_school_id ?? null, userId: req.auth.userId, ip: req.ip,
  }));
  res.json({
    message: out.creadas.length ? `Se generaron ${out.creadas.length} facturas` : 'No había facturas por generar para esa fecha',
    fecha_corte: out.fecha, creadas: out.creadas.length, revisadas: out.revisadas,
  });
}));

router.post('/facturas/:id/anular', validate(reasonSchema), handle(async (req, res) => {
  await withTx(async (client) => {
    const f = await saldoFactura(client, req.params.id, { lock: true });
    if (!f) throw new SuscripcionError(404, 'Factura no encontrada');
    if (f.status === 'anulada') throw new SuscripcionError(409, 'La factura ya está anulada');
    if (toCents(f.pagado) > 0) throw new SuscripcionError(409, 'La factura tiene pagos aprobados. Anula primero esos pagos.');
    await client.query(`UPDATE platform_invoices SET status = 'anulada', void_reason = $1, voided_by = $2 WHERE id = $3`, [req.body.reason, req.auth.userId, f.id]);
    await auditSub(client, { schoolId: f.fk_school_id, userId: req.auth.userId, ip: req.ip, action: 'factura_anulada', reason: req.body.reason, detail: { factura: f.number, monto: f.amount } });
    olvidarEstado(f.fk_school_id);
    await estadoSuscripcion(client, f.fk_school_id);
  });
  res.json({ message: 'Factura anulada' });
}));

// ─── Pagos ───────────────────────────────────────────────────────────────────

// Pago registrado por el superadmin: queda aprobado y, si cubre la deuda vencida, reactiva al colegio.
router.post('/facturas/:id/pagos', validate(platformPaymentSchema), handle(async (req, res) => {
  const out = await withTx(async (client) => {
    const f = await saldoFactura(client, req.params.id, { lock: true });
    if (!f) throw new SuscripcionError(404, 'Factura no encontrada');
    if (f.status !== 'pendiente') throw new SuscripcionError(409, f.status === 'pagada' ? 'La factura ya está pagada' : 'La factura está anulada');
    if (toCents(req.body.amount) > toCents(f.saldo)) throw new SuscripcionError(400, `El monto supera el saldo de la factura (S/ ${f.saldo})`);
    const { rows } = await client.query(
      `INSERT INTO platform_payments (fk_school_id, fk_invoice_id, amount, method, operation_number, paid_at, status, source, registered_by, validated_by, validated_at)
       VALUES ($1, $2, $3, $4, $5, COALESCE($6::date, CURRENT_DATE), 'aprobado', 'plataforma', $7, $7, NOW()) RETURNING id`,
      [f.fk_school_id, f.id, req.body.amount, req.body.method, req.body.operation_number ?? null, req.body.paid_at ?? null, req.auth.userId],
    );
    await auditSub(client, {
      schoolId: f.fk_school_id, userId: req.auth.userId, ip: req.ip, action: 'pago_registrado',
      detail: { pago: rows[0].id, factura: f.number, monto: req.body.amount, metodo: req.body.method, operacion: req.body.operation_number ?? null },
    });
    const factura = await recalcularFactura(client, f.id, { userId: req.auth.userId, ip: req.ip });
    return { id: rows[0].id, factura_estado: factura.status, estado: await estadoSuscripcion(client, f.fk_school_id) };
  });
  res.status(201).json({ message: 'Pago registrado', ...out });
}));

router.get('/pagos', handle(async (req, res) => {
  const status = ['por_validar', 'aprobado', 'rechazado', 'anulado'].includes(req.query.status) ? req.query.status : null;
  const { rows } = await db.query(
    `${PAGOS_SELECT} WHERE ($1::text IS NULL OR pp.status = $1) ORDER BY pp.created_at ${status === 'por_validar' ? 'ASC' : 'DESC'} LIMIT 200`,
    [status],
  );
  res.json({ data: rows });
}));

router.get('/pagos/:id/voucher', handle(async (req, res) => {
  const p = (await db.query(`SELECT voucher, voucher_mime FROM platform_payments WHERE id = $1`, [req.params.id])).rows[0];
  if (!p?.voucher) throw new SuscripcionError(404, 'Este pago no tiene voucher');
  res.set('Content-Type', p.voucher_mime).set('Cache-Control', 'private, no-store').set('X-Content-Type-Options', 'nosniff').send(p.voucher);
}));

router.post('/pagos/:id/aprobar', handle(async (req, res) => {
  const out = await withTx(async (client) => {
    const p = (await client.query(`SELECT * FROM platform_payments WHERE id = $1 FOR UPDATE`, [req.params.id])).rows[0];
    if (!p) throw new SuscripcionError(404, 'Pago no encontrado');
    if (p.status !== 'por_validar') throw new SuscripcionError(409, 'Este pago ya fue revisado');
    const f = await saldoFactura(client, p.fk_invoice_id, { lock: true });
    if (f.status !== 'pendiente') throw new SuscripcionError(409, 'La factura de este pago ya no está pendiente. Rechaza el pago con el motivo.');
    if (toCents(p.amount) > toCents(f.saldo)) throw new SuscripcionError(400, `El pago supera el saldo de la factura (S/ ${f.saldo})`);
    await client.query(`UPDATE platform_payments SET status = 'aprobado', validated_by = $1, validated_at = NOW() WHERE id = $2`, [req.auth.userId, p.id]);
    await auditSub(client, { schoolId: p.fk_school_id, userId: req.auth.userId, ip: req.ip, action: 'pago_aprobado', detail: { pago: p.id, factura: f.number, monto: p.amount } });
    const factura = await recalcularFactura(client, f.id, { userId: req.auth.userId, ip: req.ip });
    return { factura_estado: factura.status };
  });
  res.json({ message: 'Pago aprobado', ...out });
}));

router.post('/pagos/:id/rechazar', validate(reasonSchema), handle(async (req, res) => {
  await withTx(async (client) => {
    const p = (await client.query(`SELECT * FROM platform_payments WHERE id = $1 FOR UPDATE`, [req.params.id])).rows[0];
    if (!p) throw new SuscripcionError(404, 'Pago no encontrado');
    if (p.status !== 'por_validar') throw new SuscripcionError(409, 'Este pago ya fue revisado');
    await client.query(`UPDATE platform_payments SET status = 'rechazado', reject_reason = $1, validated_by = $2, validated_at = NOW() WHERE id = $3`, [req.body.reason, req.auth.userId, p.id]);
    await auditSub(client, { schoolId: p.fk_school_id, userId: req.auth.userId, ip: req.ip, action: 'pago_rechazado', reason: req.body.reason, detail: { pago: p.id, monto: p.amount } });
  });
  res.json({ message: 'Pago rechazado' });
}));

router.post('/pagos/:id/anular', validate(reasonSchema), handle(async (req, res) => {
  await withTx(async (client) => {
    const p = (await client.query(`SELECT * FROM platform_payments WHERE id = $1 FOR UPDATE`, [req.params.id])).rows[0];
    if (!p) throw new SuscripcionError(404, 'Pago no encontrado');
    if (p.status !== 'aprobado') throw new SuscripcionError(409, 'Solo se anulan pagos aprobados');
    await client.query(`UPDATE platform_payments SET status = 'anulado', void_reason = $1 WHERE id = $2`, [req.body.reason, p.id]);
    await auditSub(client, { schoolId: p.fk_school_id, userId: req.auth.userId, ip: req.ip, action: 'pago_anulado', reason: req.body.reason, detail: { pago: p.id, monto: p.amount } });
    await recalcularFactura(client, p.fk_invoice_id, { userId: req.auth.userId, ip: req.ip });
  });
  res.json({ message: 'Pago anulado' });
}));

// ─── Datos para pagar (los ven los colegios) ─────────────────────────────────

router.get('/ajustes', handle(async (req, res) => {
  res.json({ data: (await db.query(`SELECT * FROM platform_settings WHERE id = 1`)).rows[0] });
}));

router.put('/ajustes', validate(platformSettingsSchema), handle(async (req, res) => {
  const b = req.body;
  await withTx(async (client) => {
    await client.query(
      `INSERT INTO platform_settings (id, bank_name, bank_account, bank_cci, account_holder, yape_number, yape_name, instructions, invoice_due_days)
       VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (id) DO UPDATE SET bank_name = $1, bank_account = $2, bank_cci = $3, account_holder = $4, yape_number = $5,
              yape_name = $6, instructions = $7, invoice_due_days = $8, updated_at = NOW()`,
      [b.bank_name, b.bank_account, b.bank_cci, b.account_holder, b.yape_number, b.yape_name, b.instructions, b.invoice_due_days],
    );
    await auditSub(client, { userId: req.auth.userId, ip: req.ip, action: 'ajustes_pago_editados', detail: b });
  });
  res.json({ message: 'Datos de pago guardados' });
}));

export { codigoFactura };
export default router;
