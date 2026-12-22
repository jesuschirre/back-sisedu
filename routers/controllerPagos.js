import { Router } from 'express';
import { db } from '../config/db.js';
import { validate, checkIdParam } from '../middleware/validate.js';
import { requirePermission } from '../middleware/permissions.js';
import { refsBelongToSchool, INVALID_REFERENCE } from '../utils/tenant.js';
import {
  CHARGE_SELECT, PagoError, applyPayment, audit, buildAccount, buildReceipt, fromCents,
  generateChargesForEnrollment, getSettings, issueReceipt, parentPhones, recalcStatuses, refreshLateFees,
  soles, toCents, waLink,
} from '../utils/pagos.js';
import {
  approvePaymentSchema, cashPaymentSchema, generateChargesSchema, manualChargeSchema, paymentSettingsSchema, reasonSchema,
} from '../validation/schemas.js';

// Caja, validación de vouchers, anulaciones, recibos y reportes.
//   pagos.ver: consultar · pagos.crear: registrar pagos y generar cargos
//   pagos.editar: validar o rechazar y configurar la mora · pagos.eliminar: anular (solo dirección)
// Los pagos nunca se borran ni se editan. Todo queda en payment_audit_log.
const router = Router();
router.param('id', checkIdParam);
router.param('studentId', checkIdParam);

const VER = requirePermission('pagos.ver');
const CREAR = requirePermission('pagos.crear');
const EDITAR = requirePermission('pagos.editar');
const ANULAR = requirePermission('pagos.eliminar');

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
    if (err instanceof PagoError) return res.status(err.status).json({ error: err.message });
    if (err.code === '23505' && String(err.constraint).includes('payments_operation')) return res.status(409).json(DUP_OPERATION);
    return next(err);
  }
};

const fechaCorta = (iso) => {
  const [y, m, d] = String(iso).slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
};

// ─── Configuración de mora ───────────────────────────────────────────────────

router.get('/config', VER, handle(async (req, res) => {
  const s = await getSettings(db, req.auth.schoolId);
  res.json({ data: s });
}));

router.put('/config', EDITAR, validate(paymentSettingsSchema), handle(async (req, res) => {
  const b = req.body;
  await withTx(async (client) => {
    await getSettings(client, req.auth.schoolId);
    await client.query(
      `UPDATE school_payment_settings
          SET late_fee_enabled = $1, late_fee_type = $2, late_fee_amount = $3, late_fee_cap = $4, grace_days = $5
        WHERE fk_school_id = $6`,
      [b.late_fee_enabled, b.late_fee_type, b.late_fee_amount, b.late_fee_cap, b.grace_days, req.auth.schoolId],
    );
    await audit(client, { schoolId: req.auth.schoolId, userId: req.auth.userId, action: 'mora_configurada', detail: b, ip: req.ip });
  });
  res.json({ message: 'Configuración guardada' });
}));

// ─── Buscar estudiantes (para la caja) ───────────────────────────────────────

router.get('/alumnos', VER, handle(async (req, res) => {
  const q = String(req.query.q ?? '').trim().slice(0, 60);
  const { rows } = await db.query(
    `SELECT st.id, p.name, p.dni,
            (SELECT TRIM(CONCAT(d.name, ' ', s.name)) FROM enrollment e
               JOIN sections s ON s.id = e.fk_section_id JOIN degrees d ON d.id = s.fk_degrees
              WHERE e.fk_student_id = st.id AND LOWER(e.status) = 'activo'
              ORDER BY e.date DESC NULLS LAST, e.id DESC LIMIT 1) AS section_label
       FROM student st JOIN people p ON p.id = st.fk_people_id
      WHERE p.fk_school_id = $1 AND ($2 = '' OR p.name ILIKE '%' || $2 || '%' OR p.dni LIKE $2 || '%')
      ORDER BY p.name LIMIT 20`,
    [req.auth.schoolId, q.replace(/[%_\\]/g, '')],
  );
  res.json({ data: rows });
}));

// ─── Estado de cuenta ────────────────────────────────────────────────────────

router.get('/cuenta/:studentId', VER, handle(async (req, res) => {
  res.json(await buildAccount(db, { schoolId: req.auth.schoolId, studentId: Number(req.params.studentId) }));
}));

// ─── Cargos ──────────────────────────────────────────────────────────────────

// Genera los cargos de una matrícula o de todas las matrículas activas de un periodo (sin duplicar).
router.post('/cargos/generar', CREAR, validate(generateChargesSchema), handle(async (req, res) => {
  const { fk_enrollment_id, fk_academic_period_id } = req.body;
  const schoolId = req.auth.schoolId;
  const ids = fk_enrollment_id
    ? [fk_enrollment_id]
    : (await db.query(
      `SELECT id FROM enrollment WHERE fk_school_id = $1 AND fk_academic_periods = $2 AND LOWER(status) = 'activo' ORDER BY id`,
      [schoolId, fk_academic_period_id],
    )).rows.map((r) => r.id);
  let creados = 0;
  let sinPlan = 0;
  for (const enrollmentId of ids) {
    const r = await withTx((client) => generateChargesForEnrollment(client, { schoolId, enrollmentId, userId: req.auth.userId }));
    creados += r.created;
    if (!r.plan) sinPlan += 1;
  }
  res.json({ message: `Se generaron ${creados} cargos`, creados, matriculas: ids.length, sin_plan: sinPlan });
}));

router.post('/cargos', CREAR, validate(manualChargeSchema), handle(async (req, res) => {
  const b = req.body;
  const schoolId = req.auth.schoolId;
  const conceptOk = (await db.query(`SELECT 1 FROM fee_concepts WHERE id = $1 AND fk_school_id = $2`, [b.fk_concept_id, schoolId])).rowCount;
  if (!conceptOk || !(await refsBelongToSchool(db, schoolId, { student: b.fk_student_id }))) return res.status(400).json(INVALID_REFERENCE);
  const id = await withTx(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO charges (fk_school_id, fk_student_id, fk_concept_id, label, amount, discount_amount, final_amount, due_date, created_by)
       VALUES ($1, $2, $3, $4, $5, 0, $5, $6, $7) RETURNING id`,
      [schoolId, b.fk_student_id, b.fk_concept_id, b.label, b.amount, b.due_date, req.auth.userId],
    );
    await audit(client, { schoolId, userId: req.auth.userId, action: 'cargo_creado', chargeId: rows[0].id, detail: { amount: b.amount, label: b.label }, ip: req.ip });
    return rows[0].id;
  });
  res.status(201).json({ message: 'Cargo creado', id });
}));

// Anular un cargo: solo si no tiene pagos aprobados aplicados (primero se anulan esos pagos).
router.post('/cargos/:id/anular', ANULAR, validate(reasonSchema), handle(async (req, res) => {
  const schoolId = req.auth.schoolId;
  await withTx(async (client) => {
    const c = (await client.query(`SELECT id, status FROM charges WHERE id = $1 AND fk_school_id = $2 FOR UPDATE`, [req.params.id, schoolId])).rows[0];
    if (!c) throw new PagoError(404, 'Cargo no encontrado');
    if (c.status === 'anulado') throw new PagoError(409, 'El cargo ya está anulado');
    const paid = (await client.query(
      `SELECT COUNT(*)::int AS n FROM payment_allocations pa JOIN payments p ON p.id = pa.fk_payment_id
        WHERE pa.fk_charge_id = $1 AND p.status = 'aprobado'`,
      [c.id],
    )).rows[0].n;
    if (paid) throw new PagoError(409, 'Este cargo tiene pagos aplicados. Anula primero esos pagos.');
    await client.query(
      `UPDATE charges SET status = 'anulado', void_reason = $1, voided_by = $2, voided_at = NOW() WHERE id = $3`,
      [req.body.reason, req.auth.userId, c.id],
    );
    await audit(client, { schoolId, userId: req.auth.userId, action: 'cargo_anulado', chargeId: c.id, reason: req.body.reason, ip: req.ip });
  });
  res.json({ message: 'Cargo anulado' });
}));

// ─── Pagos ───────────────────────────────────────────────────────────────────

const PAYMENT_LIST = `
  SELECT p.id, p.fk_student_id, sp.name AS student_name, sp.dni AS student_dni, p.amount, p.method, p.operation_number,
         to_char(p.paid_at, 'YYYY-MM-DD') AS paid_at, p.status, p.source, p.reject_reason, p.void_reason,
         p.created_at, p.validated_at, p.voucher_mime IS NOT NULL AS has_voucher, p.voucher_mime, r.number AS receipt_number,
         ur.name AS registered_by_name
    FROM payments p
    JOIN student st ON st.id = p.fk_student_id
    JOIN people sp ON sp.id = st.fk_people_id
    LEFT JOIN receipts r ON r.fk_payment_id = p.id
    LEFT JOIN users u ON u.id = p.registered_by LEFT JOIN people ur ON ur.id = u.fk_people_id`;

router.get('/', VER, handle(async (req, res) => {
  const status = ['por_validar', 'aprobado', 'rechazado', 'anulado'].includes(req.query.status) ? req.query.status : null;
  const { rows } = await db.query(
    `${PAYMENT_LIST} WHERE p.fk_school_id = $1 AND ($2::text IS NULL OR p.status = $2)
      ORDER BY p.created_at ${status === 'por_validar' ? 'ASC' : 'DESC'}, p.id LIMIT 200`,
    [req.auth.schoolId, status],
  );
  res.json({ data: rows });
}));

// Pago en caja: queda aprobado, se aplica (a las cuotas más antiguas o a las elegidas) y se emite el recibo.
router.post('/', CREAR, validate(cashPaymentSchema), handle(async (req, res) => {
  const b = req.body;
  const schoolId = req.auth.schoolId;
  if (!(await refsBelongToSchool(db, schoolId, { student: b.fk_student_id }))) return res.status(400).json(INVALID_REFERENCE);
  const out = await withTx(async (client) => {
    await refreshLateFees(client, schoolId);
    const { rows } = await client.query(
      `INSERT INTO payments (fk_school_id, fk_student_id, amount, method, operation_number, paid_at, status, source,
                             registered_by, validated_by, validated_at)
       VALUES ($1, $2, $3, $4, $5, COALESCE($6::date, CURRENT_DATE), 'aprobado', 'caja', $7, $7, NOW()) RETURNING id`,
      [schoolId, b.fk_student_id, b.amount, b.method, b.operation_number, b.paid_at, req.auth.userId],
    );
    const paymentId = rows[0].id;
    const allocations = await applyPayment(client, { schoolId, paymentId, studentId: b.fk_student_id, amount: b.amount, manual: b.allocations });
    const number = await issueReceipt(client, { schoolId, paymentId });
    await audit(client, { schoolId, userId: req.auth.userId, action: 'pago_registrado', paymentId, detail: { amount: b.amount, method: b.method, allocations }, ip: req.ip });
    return { id: paymentId, receipt_number: number, allocations };
  });
  res.status(201).json({ message: 'Pago registrado', ...out });
}));

router.get('/:id/voucher', VER, handle(async (req, res) => {
  const v = (await db.query(
    `SELECT voucher, voucher_mime FROM payments WHERE id = $1 AND fk_school_id = $2`,
    [req.params.id, req.auth.schoolId],
  )).rows[0];
  if (!v?.voucher) return res.status(404).json({ error: 'Este pago no tiene voucher' });
  res.set({ 'Content-Type': v.voucher_mime, 'Content-Disposition': 'inline', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
  res.send(v.voucher);
}));

// Aprobar un voucher: se aplica a los cargos y se emite el recibo.
router.post('/:id/aprobar', EDITAR, validate(approvePaymentSchema), handle(async (req, res) => {
  const schoolId = req.auth.schoolId;
  const out = await withTx(async (client) => {
    const p = (await client.query(
      `SELECT id, fk_student_id, amount, status FROM payments WHERE id = $1 AND fk_school_id = $2 FOR UPDATE`,
      [req.params.id, schoolId],
    )).rows[0];
    if (!p) throw new PagoError(404, 'Pago no encontrado');
    if (p.status !== 'por_validar') throw new PagoError(409, 'Este pago ya fue revisado');
    await refreshLateFees(client, schoolId);
    // Primero aprobado: el recálculo de estados solo cuenta pagos aprobados.
    await client.query(
      `UPDATE payments SET status = 'aprobado', validated_by = $1, validated_at = NOW() WHERE id = $2`,
      [req.auth.userId, p.id],
    );
    const allocations = await applyPayment(client, { schoolId, paymentId: p.id, studentId: p.fk_student_id, amount: p.amount, manual: req.body.allocations });
    const number = await issueReceipt(client, { schoolId, paymentId: p.id });
    await audit(client, { schoolId, userId: req.auth.userId, action: 'pago_aprobado', paymentId: p.id, detail: { allocations }, ip: req.ip });
    return { receipt_number: number, allocations };
  });
  res.json({ message: 'Pago aprobado', ...out });
}));

router.post('/:id/rechazar', EDITAR, validate(reasonSchema), handle(async (req, res) => {
  const schoolId = req.auth.schoolId;
  await withTx(async (client) => {
    const p = (await client.query(`SELECT id, status FROM payments WHERE id = $1 AND fk_school_id = $2 FOR UPDATE`, [req.params.id, schoolId])).rows[0];
    if (!p) throw new PagoError(404, 'Pago no encontrado');
    if (p.status !== 'por_validar') throw new PagoError(409, 'Este pago ya fue revisado');
    await client.query(
      `UPDATE payments SET status = 'rechazado', reject_reason = $1, validated_by = $2, validated_at = NOW() WHERE id = $3`,
      [req.body.reason, req.auth.userId, p.id],
    );
    await audit(client, { schoolId, userId: req.auth.userId, action: 'pago_rechazado', paymentId: p.id, reason: req.body.reason, ip: req.ip });
  });
  res.json({ message: 'Pago rechazado' });
}));

// Anular: el pago deja de contar y el saldo de sus cuotas vuelve. Sus aplicaciones quedan como historial.
router.post('/:id/anular', ANULAR, validate(reasonSchema), handle(async (req, res) => {
  const schoolId = req.auth.schoolId;
  await withTx(async (client) => {
    const p = (await client.query(`SELECT id, status FROM payments WHERE id = $1 AND fk_school_id = $2 FOR UPDATE`, [req.params.id, schoolId])).rows[0];
    if (!p) throw new PagoError(404, 'Pago no encontrado');
    if (!['aprobado', 'por_validar'].includes(p.status)) throw new PagoError(409, `No se puede anular un pago ${p.status}`);
    await client.query(
      `UPDATE payments SET status = 'anulado', void_reason = $1, voided_by = $2, voided_at = NOW() WHERE id = $3`,
      [req.body.reason, req.auth.userId, p.id],
    );
    const charges = (await client.query(`SELECT fk_charge_id FROM payment_allocations WHERE fk_payment_id = $1`, [p.id])).rows.map((r) => r.fk_charge_id);
    await recalcStatuses(client, charges);
    await audit(client, { schoolId, userId: req.auth.userId, action: 'pago_anulado', paymentId: p.id, reason: req.body.reason, detail: { previous_status: p.status }, ip: req.ip });
  });
  res.json({ message: 'Pago anulado' });
}));

// Recibo: datos para la página imprimible y enlaces de WhatsApp a los apoderados con celular.
router.get('/:id/recibo', VER, handle(async (req, res) => {
  const recibo = await buildReceipt(db, { schoolId: req.auth.schoolId, paymentId: Number(req.params.id) });
  const phones = await parentPhones(db, { schoolId: req.auth.schoolId, studentId: recibo.fk_student_id });
  const texto = (nombre) => [
    `Hola${nombre ? ` ${nombre.split(' ')[0]}` : ''}, ${recibo.school_name} confirma el pago de ${recibo.student_name}.`,
    `Recibo ${recibo.code} · ${soles(recibo.amount)} · ${fechaCorta(recibo.paid_at)}.`,
    recibo.detalle.length ? `Cubre: ${recibo.detalle.map((d) => d.label).join(', ')}.` : '',
    'Puede ver y descargar el recibo en EDUSIS+, en Pagos.',
  ].filter(Boolean).join('\n');
  res.json({
    data: recibo,
    whatsapp: recibo.status === 'aprobado' ? phones.map((p) => ({ name: p.name, phone: p.phone, url: waLink(p.phone, texto(p.name)) })) : [],
  });
}));

// ─── Reportes ────────────────────────────────────────────────────────────────

// Morosos: estudiantes con cuotas vencidas y saldo, por grado y sección.
router.get('/reportes/morosos', VER, handle(async (req, res) => {
  const schoolId = req.auth.schoolId;
  const period = /^\d+$/.test(String(req.query.period ?? '')) ? Number(req.query.period) : null;
  const section = /^\d+$/.test(String(req.query.section ?? '')) ? Number(req.query.section) : null;
  await refreshLateFees(db, schoolId);
  const { rows } = await db.query(
    `WITH v AS (${CHARGE_SELECT} WHERE c.fk_school_id = $1 AND c.status IN ('pendiente', 'parcial') AND c.due_date < CURRENT_DATE)
     SELECT v.fk_student_id AS student_id, sp.name AS student_name, sp.dni AS student_dni,
            m.section_id, m.section_label, m.level_name,
            COUNT(*)::int AS cuotas_vencidas, SUM(v.balance)::numeric(10,2) AS deuda_vencida,
            to_char(MIN(v.due_date::date), 'YYYY-MM-DD') AS vencida_desde
       FROM v
       JOIN student st ON st.id = v.fk_student_id
       JOIN people sp ON sp.id = st.fk_people_id
       LEFT JOIN enrollment e ON e.id = v.fk_enrollment_id
       LEFT JOIN LATERAL (
         SELECT s.id AS section_id, TRIM(CONCAT(d.name, ' ', s.name)) AS section_label, l.name AS level_name
           FROM sections s JOIN degrees d ON d.id = s.fk_degrees LEFT JOIN levels l ON l.id = d.fk_levels
          WHERE s.id = e.fk_section_id
       ) m ON true
      WHERE v.balance > 0
        AND ($2::int IS NULL OR e.fk_academic_periods = $2)
        AND ($3::int IS NULL OR e.fk_section_id = $3)
      GROUP BY v.fk_student_id, sp.name, sp.dni, m.section_id, m.section_label, m.level_name
      ORDER BY m.section_label NULLS LAST, deuda_vencida DESC`,
    [schoolId, period, section],
  );
  res.json({ data: rows });
}));

// Caja del día: pagos aprobados de una fecha, con totales por método.
router.get('/reportes/caja', VER, handle(async (req, res) => {
  const fecha = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.fecha ?? '')) ? req.query.fecha : null;
  const { rows } = await db.query(
    `${PAYMENT_LIST} WHERE p.fk_school_id = $1 AND p.paid_at = COALESCE($2::date, CURRENT_DATE) AND p.status IN ('aprobado', 'anulado')
      ORDER BY p.created_at, p.id`,
    [req.auth.schoolId, fecha],
  );
  const totales = {};
  let total = 0;
  for (const p of rows.filter((r) => r.status === 'aprobado')) {
    totales[p.method] = (totales[p.method] ?? 0) + toCents(p.amount);
    total += toCents(p.amount);
  }
  res.json({
    fecha: fecha ?? new Date().toISOString().slice(0, 10),
    pagos: rows,
    por_metodo: ['efectivo', 'yape', 'plin', 'transferencia'].map((m) => ({ method: m, total: fromCents(totales[m] ?? 0) })),
    total: fromCents(total),
  });
}));

// Recordatorios: cuotas vencidas y por vencer (próximos N días) con WhatsApp a cada apoderado.
router.get('/reportes/recordatorios', VER, handle(async (req, res) => {
  const schoolId = req.auth.schoolId;
  const dias = Math.min(Math.max(Number(req.query.dias) || 7, 0), 60);
  await refreshLateFees(db, schoolId);
  const school = (await db.query(`SELECT name FROM school WHERE id = $1`, [schoolId])).rows[0];
  const { rows } = await db.query(
    `${CHARGE_SELECT}
      WHERE c.fk_school_id = $1 AND c.status IN ('pendiente', 'parcial') AND c.due_date <= CURRENT_DATE + $2::int
      ORDER BY c.due_date, c.id`,
    [schoolId, dias],
  );
  const abiertos = rows.filter((c) => Number(c.balance) > 0);
  const studentIds = [...new Set(abiertos.map((c) => c.fk_student_id))];
  const alumnos = studentIds.length ? (await db.query(
    `SELECT st.id, p.name,
            (SELECT COALESCE(json_agg(json_build_object('name', pp.name, 'phone', pp.phone) ORDER BY pp.name), '[]')
               FROM student_parent spr JOIN parent pa ON pa.id = spr.fk_parent_id JOIN people pp ON pp.id = pa.fk_people_id
              WHERE spr.fk_student_id = st.id) AS parents
       FROM student st JOIN people p ON p.id = st.fk_people_id WHERE st.id = ANY($1::int[])`,
    [studentIds],
  )).rows : [];
  const porId = new Map(alumnos.map((a) => [a.id, a]));
  const data = abiertos.map((c) => {
    const a = porId.get(c.fk_student_id);
    const estado = c.vencido ? 'vencida' : 'por_vencer';
    const texto = (nombre) => [
      `Hola${nombre ? ` ${nombre.split(' ')[0]}` : ''}, le saludamos de ${school.name}.`,
      estado === 'vencida'
        ? `Le recordamos que la cuota «${c.label}» de ${a.name} venció el ${fechaCorta(c.due_date)}. Saldo pendiente: ${soles(c.balance)}.`
        : `Le recordamos que la cuota «${c.label}» de ${a.name} vence el ${fechaCorta(c.due_date)}. Monto: ${soles(c.balance)}.`,
      'Puede pagar por Yape, Plin o transferencia y subir su voucher en EDUSIS+, en Pagos. Si ya pagó, por favor ignore este mensaje.',
    ].join('\n');
    return {
      charge_id: c.id, label: c.label, due_date: c.due_date, balance: c.balance, late_fee: c.late_fee, estado,
      student_id: c.fk_student_id, student_name: a?.name,
      parents: (a?.parents ?? []).map((p) => ({ name: p.name, phone: p.phone, url: p.phone ? waLink(p.phone, texto(p.name)) : null })),
    };
  });
  res.json({ dias, data });
}));

export default router;
