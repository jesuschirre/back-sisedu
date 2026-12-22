// Lógica del módulo de pagos. Todas las funciones reciben un cliente de pg:
// las que escriben deben llamarse dentro de una transacción (BEGIN … COMMIT).
//
// Dinero: la base guarda DECIMAL(10,2) y pg lo devuelve como texto.
// En JS se trabaja en céntimos (enteros) para no arrastrar errores de coma flotante.

export class PagoError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const toCents = (v) => Math.round(Number(v) * 100);
export const fromCents = (c) => (c / 100).toFixed(2);
export const soles = (v) => `S/ ${Number(v).toFixed(2)}`;

// Saldo de cada cargo: monto final + mora − lo aplicado por pagos aprobados.
// "vencido" se calcula aquí (no se guarda).
export const CHARGE_SELECT = `
  SELECT c.id, c.fk_student_id, c.fk_enrollment_id, c.fk_concept_id, fc.name AS concept_name, c.label,
         c.amount, c.discount_amount, c.final_amount, c.late_fee, to_char(c.due_date, 'YYYY-MM-DD') AS due_date,
         c.status, c.void_reason, c.created_at,
         COALESCE(a.paid, 0)::numeric(10,2) AS paid,
         CASE WHEN c.status = 'anulado' THEN 0
              ELSE GREATEST(c.final_amount + c.late_fee - COALESCE(a.paid, 0), 0) END::numeric(10,2) AS balance,
         (c.status IN ('pendiente', 'parcial') AND c.due_date < CURRENT_DATE) AS vencido
    FROM charges c
    JOIN fee_concepts fc ON fc.id = c.fk_concept_id
    LEFT JOIN LATERAL (
      SELECT SUM(pa.amount) AS paid
        FROM payment_allocations pa JOIN payments p ON p.id = pa.fk_payment_id AND p.status = 'aprobado'
       WHERE pa.fk_charge_id = c.id
    ) a ON true`;

/** Estado para mostrar: anulado, pagado, vencido, parcial o pendiente. */
export const estadoCargo = (c) => (c.status === 'anulado' || c.status === 'pagado' ? c.status : c.vencido ? 'vencido' : c.status);

export async function audit(client, { schoolId, userId, action, paymentId = null, chargeId = null, reason = null, detail = null, ip = null }) {
  await client.query(
    `INSERT INTO payment_audit_log (fk_school_id, user_id, action, fk_payment_id, fk_charge_id, reason, detail, ip)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [schoolId, userId ?? null, action, paymentId, chargeId, reason, detail ? JSON.stringify(detail) : null, ip],
  );
}

export async function getSettings(client, schoolId) {
  await client.query(
    `INSERT INTO school_payment_settings (fk_school_id) VALUES ($1) ON CONFLICT DO NOTHING`,
    [schoolId],
  );
  return (await client.query(
    `SELECT late_fee_enabled, late_fee_type, late_fee_amount, late_fee_cap, grace_days, last_receipt_number
       FROM school_payment_settings WHERE fk_school_id = $1`,
    [schoolId],
  )).rows[0];
}

// ─── Descuentos ──────────────────────────────────────────────────────────────

/** Descuentos activos del alumno en un periodo. */
async function studentDiscounts(client, schoolId, studentId, periodId) {
  return (await client.query(
    `SELECT d.id, d.name, d.type, d.value, d.fk_concept_id
       FROM student_discounts sd JOIN discounts d ON d.id = sd.fk_discount_id AND d.active
      WHERE sd.fk_school_id = $1 AND sd.fk_student_id = $2 AND sd.fk_academic_period_id = $3`,
    [schoolId, studentId, periodId],
  )).rows;
}

/** Descuento en céntimos para un monto y concepto. Varios se suman; nunca supera el monto. */
export function discountFor(amountCents, conceptId, discounts) {
  let total = 0;
  for (const d of discounts) {
    if (d.fk_concept_id && d.fk_concept_id !== conceptId) continue;
    total += d.type === 'porcentaje' ? Math.round((amountCents * toCents(d.value)) / 10000) : toCents(d.value);
  }
  return Math.min(total, amountCents);
}

// ─── Generación de cargos ────────────────────────────────────────────────────

/**
 * Genera los cargos de una matrícula según el plan de su periodo y grado (o, si no hay, de su nivel),
 * con los descuentos del alumno. No duplica: una cuota del plan se genera una sola vez por matrícula.
 */
export async function generateChargesForEnrollment(client, { schoolId, enrollmentId, userId }) {
  const mat = (await client.query(
    `SELECT e.id, e.fk_student_id, e.fk_academic_periods AS period_id, d.id AS degree_id, d.fk_levels AS level_id
       FROM enrollment e
       LEFT JOIN sections s ON s.id = e.fk_section_id
       LEFT JOIN degrees d ON d.id = s.fk_degrees
      WHERE e.id = $1 AND e.fk_school_id = $2`,
    [enrollmentId, schoolId],
  )).rows[0];
  if (!mat) throw new PagoError(404, 'Matrícula no encontrada');
  if (!mat.degree_id) return { created: 0, plan: null, reason: 'La matrícula no tiene grado y sección' };

  const plan = (await client.query(
    `SELECT id, name FROM payment_plans
      WHERE fk_school_id = $1 AND active AND fk_academic_period_id = $2
        AND (fk_degree_id = $3 OR fk_level_id = $4)
      ORDER BY (fk_degree_id IS NOT NULL) DESC, id DESC
      LIMIT 1`,
    [schoolId, mat.period_id, mat.degree_id, mat.level_id],
  )).rows[0];
  if (!plan) return { created: 0, plan: null, reason: 'No hay un plan de pagos para su periodo y grado o nivel' };

  const items = (await client.query(
    `SELECT id, fk_concept_id, label, amount, to_char(due_date, 'YYYY-MM-DD') AS due_date
       FROM payment_plan_items WHERE fk_plan_id = $1 ORDER BY due_date, "order", id`,
    [plan.id],
  )).rows;
  const discounts = await studentDiscounts(client, schoolId, mat.fk_student_id, mat.period_id);

  let created = 0;
  for (const it of items) {
    const amount = toCents(it.amount);
    const discount = discountFor(amount, it.fk_concept_id, discounts);
    const { rowCount } = await client.query(
      `INSERT INTO charges (fk_school_id, fk_student_id, fk_enrollment_id, fk_concept_id, fk_plan_item_id, label,
                            amount, discount_amount, final_amount, due_date, status, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
               CASE WHEN $9::numeric = 0 THEN 'pagado' ELSE 'pendiente' END, $11)
       ON CONFLICT (fk_enrollment_id, fk_plan_item_id) WHERE fk_enrollment_id IS NOT NULL AND fk_plan_item_id IS NOT NULL
       DO NOTHING`,
      [schoolId, mat.fk_student_id, mat.id, it.fk_concept_id, it.id, it.label,
        fromCents(amount), fromCents(discount), fromCents(amount - discount), it.due_date, userId ?? null],
    );
    created += rowCount;
  }
  if (created) {
    await audit(client, { schoolId, userId, action: 'cargos_generados', detail: { enrollment_id: mat.id, plan_id: plan.id, created } });
  }
  return { created, plan: { id: plan.id, name: plan.name } };
}

/**
 * Recalcula el descuento de los cargos de plan del alumno en un periodo que aún no tienen pagos.
 * Se usa al asignar o quitar un descuento. Los cargos con pagos no cambian.
 */
export async function recomputeDiscounts(client, { schoolId, studentId, periodId }) {
  const discounts = await studentDiscounts(client, schoolId, studentId, periodId);
  const { rows } = await client.query(
    `SELECT c.id, c.amount, c.fk_concept_id
       FROM charges c JOIN enrollment e ON e.id = c.fk_enrollment_id
      WHERE c.fk_school_id = $1 AND c.fk_student_id = $2 AND e.fk_academic_periods = $3
        AND c.status IN ('pendiente', 'pagado') AND c.fk_plan_item_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM payment_allocations pa JOIN payments p ON p.id = pa.fk_payment_id
                         WHERE pa.fk_charge_id = c.id AND p.status IN ('aprobado', 'anulado'))
      FOR UPDATE OF c`,
    [schoolId, studentId, periodId],
  );
  for (const c of rows) {
    const amount = toCents(c.amount);
    const discount = discountFor(amount, c.fk_concept_id, discounts);
    await client.query(
      `UPDATE charges SET discount_amount = $1, final_amount = $2,
              status = CASE WHEN $2::numeric = 0 THEN 'pagado' ELSE 'pendiente' END
        WHERE id = $3`,
      [fromCents(discount), fromCents(amount - discount), c.id],
    );
  }
  return rows.length;
}

// ─── Mora ────────────────────────────────────────────────────────────────────

/**
 * Calcula la mora de los cargos vencidos del colegio (después de los días de gracia), con tope.
 * fijo_unico: el monto una sola vez. por_dia: el monto por cada día de atraso.
 * Solo crece y solo en cargos pendientes o parciales. Si la mora está desactivada, no hace nada.
 */
export async function refreshLateFees(client, schoolId) {
  const s = await getSettings(client, schoolId);
  if (!s.late_fee_enabled || Number(s.late_fee_amount) <= 0 || Number(s.late_fee_cap) <= 0) return 0;
  const { rowCount } = await client.query(
    `UPDATE charges c
        SET late_fee = x.fee
       FROM (
         SELECT id, LEAST($2::numeric,
                  CASE WHEN $3 = 'por_dia'
                       THEN $4::numeric * (CURRENT_DATE - (due_date + $5::int))
                       ELSE $4::numeric END)::numeric(10,2) AS fee
           FROM charges
          WHERE fk_school_id = $1 AND status IN ('pendiente', 'parcial')
            AND CURRENT_DATE > due_date + $5::int
       ) x
      WHERE c.id = x.id AND x.fee > c.late_fee`,
    [schoolId, s.late_fee_cap, s.late_fee_type, s.late_fee_amount, s.grace_days],
  );
  return rowCount;
}

// ─── Estados y aplicación de pagos ───────────────────────────────────────────

/** Recalcula pendiente / parcial / pagado desde las aplicaciones de pagos aprobados. */
export async function recalcStatuses(client, chargeIds) {
  if (!chargeIds.length) return;
  await client.query(
    `UPDATE charges c
        SET status = CASE WHEN x.paid >= c.final_amount + c.late_fee THEN 'pagado'
                          WHEN x.paid > 0 THEN 'parcial' ELSE 'pendiente' END
       FROM (
         SELECT c2.id, COALESCE(SUM(pa.amount) FILTER (WHERE p.status = 'aprobado'), 0) AS paid
           FROM charges c2
           LEFT JOIN payment_allocations pa ON pa.fk_charge_id = c2.id
           LEFT JOIN payments p ON p.id = pa.fk_payment_id
          WHERE c2.id = ANY($1::int[])
          GROUP BY c2.id
       ) x
      WHERE c.id = x.id AND c.status <> 'anulado'`,
    [chargeIds],
  );
}

/**
 * Aplica un pago a los cargos abiertos del alumno.
 * - Sin "manual": a las cuotas más antiguas primero.
 * - Con "manual" ([{ fk_charge_id, amount }]): exactamente esas, y deben sumar el monto del pago.
 * Bloquea los cargos del alumno (FOR UPDATE) para que dos cajas no apliquen dos veces.
 */
export async function applyPayment(client, { schoolId, paymentId, studentId, amount, manual = null }) {
  const total = toCents(amount);
  const ids = (await client.query(
    `SELECT id FROM charges
      WHERE fk_school_id = $1 AND fk_student_id = $2 AND status IN ('pendiente', 'parcial')
      ORDER BY due_date, id
      FOR UPDATE`,
    [schoolId, studentId],
  )).rows.map((r) => r.id);
  const abiertos = ids.length
    ? (await client.query(`${CHARGE_SELECT} WHERE c.id = ANY($1::int[]) ORDER BY c.due_date, c.id`, [ids])).rows
    : [];
  const saldo = new Map(abiertos.map((c) => [c.id, toCents(c.balance)]));
  const deuda = [...saldo.values()].reduce((a, b) => a + b, 0);

  const plan = [];
  if (manual && manual.length) {
    let suma = 0;
    for (const m of manual) {
      const cents = toCents(m.amount);
      if (!saldo.has(m.fk_charge_id)) throw new PagoError(400, 'Alguna de las cuotas elegidas no está pendiente para este estudiante');
      if (cents <= 0) throw new PagoError(400, 'Cada monto aplicado debe ser mayor que cero');
      if (cents > saldo.get(m.fk_charge_id)) throw new PagoError(400, 'Un monto aplicado supera el saldo de su cuota');
      suma += cents;
      plan.push({ id: m.fk_charge_id, cents });
    }
    if (suma !== total) throw new PagoError(400, `Los montos aplicados (${soles(fromCents(suma))}) deben sumar el monto del pago (${soles(fromCents(total))})`);
  } else {
    if (total > deuda) {
      throw new PagoError(400, deuda === 0
        ? 'El estudiante no tiene cuotas pendientes'
        : `El monto supera la deuda pendiente del estudiante (${soles(fromCents(deuda))})`);
    }
    let resto = total;
    for (const c of abiertos) {
      if (resto === 0) break;
      const cents = Math.min(resto, saldo.get(c.id));
      if (cents > 0) plan.push({ id: c.id, cents });
      resto -= cents;
    }
  }

  for (const p of plan) {
    await client.query(
      `INSERT INTO payment_allocations (fk_payment_id, fk_charge_id, amount) VALUES ($1, $2, $3)`,
      [paymentId, p.id, fromCents(p.cents)],
    );
  }
  await recalcStatuses(client, plan.map((p) => p.id));
  return plan.map((p) => ({ fk_charge_id: p.id, amount: fromCents(p.cents) }));
}

/** Emite el recibo de un pago aprobado con el siguiente número del colegio. */
export async function issueReceipt(client, { schoolId, paymentId }) {
  await getSettings(client, schoolId);
  const { rows } = await client.query(
    `UPDATE school_payment_settings SET last_receipt_number = last_receipt_number + 1
      WHERE fk_school_id = $1 RETURNING last_receipt_number`,
    [schoolId],
  );
  const number = rows[0].last_receipt_number;
  await client.query(
    `INSERT INTO receipts (fk_school_id, fk_payment_id, number) VALUES ($1, $2, $3)`,
    [schoolId, paymentId, number],
  );
  return number;
}

export const receiptCode = (n) => `R-${String(n).padStart(6, '0')}`;

// ─── Vouchers ────────────────────────────────────────────────────────────────

export const VOUCHER_MAX_BYTES = 2 * 1024 * 1024;
export const VOUCHER_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'application/pdf'];

/** Tipo real del voucher según sus primeros bytes (no se confía en el Content-Type). */
export function detectVoucherType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (buf.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf';
  return null;
}

// ─── Lecturas compartidas (personal y apoderado) ─────────────────────────────

/** Estado de cuenta de un alumno: cargos con saldo, pagos y totales. */
export async function buildAccount(client, { schoolId, studentId, includeVoided = true }) {
  const student = (await client.query(
    `SELECT st.id, p.name, p.dni FROM student st JOIN people p ON p.id = st.fk_people_id
      WHERE st.id = $1 AND p.fk_school_id = $2`,
    [studentId, schoolId],
  )).rows[0];
  if (!student) throw new PagoError(404, 'Estudiante no encontrado');
  await refreshLateFees(client, schoolId);

  const cargos = (await client.query(
    `${CHARGE_SELECT} WHERE c.fk_school_id = $1 AND c.fk_student_id = $2 ${includeVoided ? '' : `AND c.status <> 'anulado'`}
      ORDER BY c.due_date, c.id`,
    [schoolId, studentId],
  )).rows.map((c) => ({ ...c, estado: estadoCargo(c) }));

  const pagos = (await client.query(
    `SELECT p.id, p.amount, p.method, p.operation_number, to_char(p.paid_at, 'YYYY-MM-DD') AS paid_at, p.status, p.source,
            p.reject_reason, p.void_reason, p.created_at, p.validated_at, p.voucher_mime IS NOT NULL AS has_voucher,
            r.number AS receipt_number,
            (SELECT COALESCE(json_agg(json_build_object('fk_charge_id', pa.fk_charge_id, 'label', c.label, 'amount', pa.amount) ORDER BY c.due_date), '[]')
               FROM payment_allocations pa JOIN charges c ON c.id = pa.fk_charge_id WHERE pa.fk_payment_id = p.id) AS allocations
       FROM payments p LEFT JOIN receipts r ON r.fk_payment_id = p.id
      WHERE p.fk_school_id = $1 AND p.fk_student_id = $2
      ORDER BY p.created_at DESC, p.id DESC`,
    [schoolId, studentId],
  )).rows;

  const vivos = cargos.filter((c) => c.status !== 'anulado');
  const sum = (list, f) => fromCents(list.reduce((a, c) => a + toCents(c[f]), 0));
  return {
    student,
    cargos,
    pagos,
    totales: {
      cargado: fromCents(vivos.reduce((a, c) => a + toCents(c.final_amount) + toCents(c.late_fee), 0)),
      pagado: sum(vivos, 'paid'),
      saldo: sum(vivos, 'balance'),
      vencido: sum(vivos.filter((c) => c.vencido), 'balance'),
      por_validar: sum(pagos.filter((p) => p.status === 'por_validar'), 'amount'),
    },
  };
}

/** Datos del recibo de un pago (para la página imprimible y el mensaje de WhatsApp). */
export async function buildReceipt(client, { schoolId, paymentId, studentId = null }) {
  const r = (await client.query(
    `SELECT p.id, p.fk_student_id, p.amount, p.method, p.operation_number, to_char(p.paid_at, 'YYYY-MM-DD') AS paid_at,
            p.status, p.void_reason, p.voided_at, rc.number, rc.issued_at,
            sp.name AS student_name, sp.dni AS student_dni, sc.name AS school_name,
            ur.name AS registered_by_name, uv.name AS validated_by_name
       FROM payments p
       JOIN receipts rc ON rc.fk_payment_id = p.id
       JOIN student st ON st.id = p.fk_student_id
       JOIN people sp ON sp.id = st.fk_people_id
       JOIN school sc ON sc.id = p.fk_school_id
       LEFT JOIN users u1 ON u1.id = p.registered_by LEFT JOIN people ur ON ur.id = u1.fk_people_id
       LEFT JOIN users u2 ON u2.id = p.validated_by LEFT JOIN people uv ON uv.id = u2.fk_people_id
      WHERE p.id = $1 AND p.fk_school_id = $2 AND ($3::int IS NULL OR p.fk_student_id = $3)`,
    [paymentId, schoolId, studentId],
  )).rows[0];
  if (!r) throw new PagoError(404, 'Recibo no encontrado');
  const detalle = (await client.query(
    `SELECT c.label, fc.name AS concept_name, pa.amount
       FROM payment_allocations pa JOIN charges c ON c.id = pa.fk_charge_id JOIN fee_concepts fc ON fc.id = c.fk_concept_id
      WHERE pa.fk_payment_id = $1 ORDER BY c.due_date, c.id`,
    [paymentId],
  )).rows;
  return { ...r, code: receiptCode(r.number), detalle };
}

/** Celulares (wa.me) de los apoderados de un alumno. */
export async function parentPhones(client, { schoolId, studentId }) {
  return (await client.query(
    `SELECT pp.name, pp.phone
       FROM student_parent spr
       JOIN parent pa ON pa.id = spr.fk_parent_id
       JOIN people pp ON pp.id = pa.fk_people_id
      WHERE spr.fk_student_id = $1 AND pp.fk_school_id = $2 AND pp.phone IS NOT NULL
      ORDER BY pp.name`,
    [studentId, schoolId],
  )).rows;
}

export const waLink = (phone, text) => `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
