// Suscripciones de la plataforma: módulos del plan, estado de acceso, facturas y pagos.
// El acceso (aviso, mora, solo lectura) se calcula al leer, con la fecha de la base de datos.
import { db } from '../config/db.js';
import { toCents, fromCents, soles } from './pagos.js';

export const MODULOS = ['pagos', 'libretas', 'siagie', 'horarios', 'comunicaciones'];
export const MODULO_LABEL = {
  pagos: 'Pagos',
  libretas: 'Libretas de notas',
  siagie: 'SIAGIE',
  horarios: 'Horarios',
  comunicaciones: 'Comunicaciones (avisos)',
};
export const DIAS_AVISO = 5;
export const PRUEBA_DIAS = 30;

export class SuscripcionError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function auditSub(client, { schoolId = null, userId = null, action, reason = null, detail = null, ip = null }) {
  await client.query(
    `INSERT INTO subscription_audit_log (fk_school_id, fk_user_id, action, reason, detail, ip) VALUES ($1, $2, $3, $4, $5, $6)`,
    [schoolId, userId, action, reason, detail ? JSON.stringify(detail) : null, ip],
  );
}

// ─── Estado de acceso ────────────────────────────────────────────────────────

const fechaCorta = (iso) => {
  const [y, m, d] = String(iso).slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
};

/**
 * Calcula qué puede hacer el colegio hoy.
 * acceso: completo | aviso (vence en ≤5 días) | mora (venció, dentro de los días de gracia) | solo_lectura.
 * Además sincroniza el estado guardado: activa ↔ vencida (y prueba → vencida al terminar la gracia).
 */
export async function estadoSuscripcion(client, schoolId) {
  const sub = (await client.query(
    `SELECT s.id, s.status, s.fk_plan_id, s.billing_cycle, s.agreed_price, s.grace_days, s.status_reason,
            to_char(s.trial_ends_at, 'YYYY-MM-DD') AS trial_ends_at,
            (s.trial_ends_at - CURRENT_DATE) AS dias_prueba,
            p.name AS plan_name, p.pricing_type, p.price, p.student_limit, p.modules,
            inv.due_date, inv.dias_factura, inv.deuda, inv.pendientes
       FROM subscriptions s
       LEFT JOIN plans p ON p.id = s.fk_plan_id
       LEFT JOIN LATERAL (
         SELECT to_char(MIN(i.due_date), 'YYYY-MM-DD') AS due_date,
                (MIN(i.due_date) - CURRENT_DATE) AS dias_factura,
                COALESCE(SUM(i.amount - COALESCE(pg.pagado, 0)), 0)::numeric(10,2) AS deuda,
                COUNT(*)::int AS pendientes
           FROM platform_invoices i
           LEFT JOIN LATERAL (
             SELECT SUM(pp.amount) AS pagado FROM platform_payments pp WHERE pp.fk_invoice_id = i.id AND pp.status = 'aprobado'
           ) pg ON true
          WHERE i.fk_school_id = s.fk_school_id AND i.status = 'pendiente'
       ) inv ON true
      WHERE s.fk_school_id = $1`,
    [schoolId],
  )).rows[0];

  // Sin suscripción (no debería pasar): no se bloquea a nadie por un error de datos.
  if (!sub) return { status: null, acceso: 'completo', modules: [...MODULOS], banner: null, deuda: '0.00', plan: null };

  const modules = sub.status === 'prueba' || !sub.fk_plan_id ? [...MODULOS] : (sub.modules ?? []);
  const grace = Number(sub.grace_days);
  let acceso = 'completo';
  let banner = null;

  const porFecha = (dias, vence, que) => {
    if (dias == null || dias > DIAS_AVISO) return;
    if (dias >= 0) {
      acceso = 'aviso';
      banner = { tipo: 'aviso', vence, mensaje: dias === 0 ? `${que} vence hoy.` : `${que} vence en ${dias} ${dias === 1 ? 'día' : 'días'} (${fechaCorta(vence)}).` };
    } else if (-dias <= grace) {
      acceso = 'mora';
      const quedan = grace + dias;
      banner = {
        tipo: 'mora', vence,
        mensaje: `${que} venció el ${fechaCorta(vence)}. Si no se regulariza en ${quedan} ${quedan === 1 ? 'día' : 'días'}, el sistema pasará a solo lectura.`,
      };
    } else {
      acceso = 'solo_lectura';
      banner = { tipo: 'solo_lectura', vence, mensaje: `${que} venció el ${fechaCorta(vence)}. El sistema está en modo solo lectura: puede ver y exportar, pero no crear ni editar. Ningún dato se ha borrado.` };
    }
  };

  if (sub.status === 'suspendida' || sub.status === 'cancelada') {
    acceso = 'solo_lectura';
    banner = {
      tipo: 'solo_lectura', vence: null,
      mensaje: `La suscripción está ${sub.status}. El sistema está en modo solo lectura: puede ver y exportar, pero no crear ni editar. Ningún dato se ha borrado.`,
    };
  } else if (sub.status === 'prueba' || !sub.fk_plan_id) {
    // Sin plan contratado manda la fecha de fin de la prueba (también si ya pasó a «vencida»)
    porFecha(sub.dias_prueba == null ? null : Number(sub.dias_prueba), sub.trial_ends_at, 'La prueba gratis');
  } else if (sub.pendientes > 0) {
    porFecha(Number(sub.dias_factura), sub.due_date, sub.pendientes > 1 ? `Hay ${sub.pendientes} facturas pendientes. La más antigua` : 'La factura del servicio');
  }

  // Sincroniza el estado guardado con lo calculado (para el panel y la auditoría)
  let status = sub.status;
  if (acceso === 'solo_lectura' && (status === 'activa' || status === 'prueba')) status = 'vencida';
  else if (status === 'vencida' && acceso !== 'solo_lectura' && sub.fk_plan_id) status = 'activa';
  if (status !== sub.status) {
    await client.query(`UPDATE subscriptions SET status = $1, updated_at = NOW() WHERE id = $2`, [status, sub.id]);
    await auditSub(client, { schoolId, action: 'estado_automatico', detail: { de: sub.status, a: status } });
  }

  return {
    status,
    acceso,
    modules,
    banner,
    deuda: sub.deuda ?? '0.00',
    trial_ends_at: sub.trial_ends_at,
    plan: sub.fk_plan_id ? { id: sub.fk_plan_id, name: sub.plan_name, pricing_type: sub.pricing_type, price: sub.price, student_limit: sub.student_limit } : null,
  };
}

// Caché breve por colegio: el guard corre en cada petición. En tests no se usa.
const CACHE_MS = process.env.NODE_ENV === 'test' ? 0 : 30_000;
const cache = new Map();

export async function estadoCacheado(schoolId) {
  const hit = cache.get(schoolId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.estado;
  const estado = await estadoSuscripcion(db, schoolId);
  if (CACHE_MS) cache.set(schoolId, { estado, at: Date.now() });
  return estado;
}

export const olvidarEstado = (schoolId) => (schoolId == null ? cache.clear() : cache.delete(Number(schoolId)));

/** Lo que recibe el frontend en la sesión. */
export async function suscripcionParaSesion(schoolId) {
  if (!schoolId) return null;
  const e = await estadoCacheado(schoolId);
  return { status: e.status, acceso: e.acceso, modules: e.modules, banner: e.banner, plan_name: e.plan?.name ?? null };
}

// ─── Alumnos facturables y facturas ──────────────────────────────────────────

/** Alumnos con matrícula activa a la fecha de corte. */
export async function alumnosFacturables(client, schoolId, corte = null) {
  const { rows } = await client.query(
    `SELECT COUNT(DISTINCT e.fk_student_id)::int AS n
       FROM enrollment e
      WHERE e.fk_school_id = $1 AND LOWER(e.status) = 'activo'
        AND (e.date IS NULL OR e.date <= COALESCE($2::date, CURRENT_DATE))`,
    [schoolId, corte],
  );
  return rows[0].n;
}

/** Monto de un periodo: precio unitario (acordado o del plan) × alumnos (si es por alumno) × meses. */
export function calcularMonto({ pricingType, unitPrice, students, months }) {
  const unit = toCents(unitPrice);
  const cents = pricingType === 'por_alumno' ? unit * students * months : unit * months;
  return fromCents(cents);
}

/**
 * Genera las facturas del periodo que contiene la fecha de corte, para las suscripciones activas o vencidas
 * con plan. Mensual: el mes de la fecha de corte. Anual: 12 meses desde el primer día de ese mes.
 * No duplica: si ya hay una factura que cubre la fecha de corte, el colegio se omite.
 */
export async function generarFacturas(client, { corte = null, userId = null, ip = null, schoolId = null } = {}) {
  const fecha = (await client.query(`SELECT to_char(COALESCE($1::date, CURRENT_DATE), 'YYYY-MM-DD') AS d`, [corte])).rows[0].d;
  const ajustes = (await client.query(`SELECT invoice_due_days FROM platform_settings WHERE id = 1`)).rows[0];
  const plazo = ajustes?.invoice_due_days ?? 10;
  const subs = (await client.query(
    `SELECT s.id, s.fk_school_id, s.billing_cycle, s.agreed_price, p.id AS plan_id, p.name, p.pricing_type, p.price, p.student_limit
       FROM subscriptions s JOIN plans p ON p.id = s.fk_plan_id
      WHERE s.status IN ('activa', 'vencida') AND ($2::int IS NULL OR s.fk_school_id = $2)
        AND NOT EXISTS (SELECT 1 FROM platform_invoices i WHERE i.fk_subscription_id = s.id AND i.status <> 'anulada'
                         AND i.period_start <= $1::date AND i.period_end >= $1::date)
        AND (s.starts_at IS NULL OR s.starts_at <= $1::date)
      ORDER BY s.fk_school_id`,
    [fecha, schoolId],
  )).rows;

  const creadas = [];
  for (const s of subs) {
    const months = s.billing_cycle === 'anual' ? 12 : 1;
    const students = await alumnosFacturables(client, s.fk_school_id, fecha);
    const unitPrice = s.agreed_price ?? s.price;
    const amount = calcularMonto({ pricingType: s.pricing_type, unitPrice, students, months });
    const { rows } = await client.query(
      `INSERT INTO platform_invoices (fk_school_id, fk_subscription_id, fk_plan_id, plan_name, pricing_type, billing_cycle,
                                      period_start, period_end, cutoff_date, billable_students, student_limit, unit_price, months, amount, due_date)
       VALUES ($1, $2, $3, $4, $5, $6,
               date_trunc('month', $7::date)::date,
               (date_trunc('month', $7::date) + make_interval(months => $8) - interval '1 day')::date,
               $7::date, $9, $10, $11, $8, $12, $7::date + $13::int)
       ON CONFLICT (fk_school_id, period_start) DO NOTHING
       RETURNING id, number, fk_school_id, amount, billable_students`,
      [s.fk_school_id, s.id, s.plan_id, s.name, s.pricing_type, s.billing_cycle, fecha, months, students, s.student_limit, unitPrice, amount, plazo],
    );
    if (rows[0]) {
      creadas.push(rows[0]);
      await auditSub(client, {
        schoolId: s.fk_school_id, userId, ip, action: 'factura_generada',
        detail: { factura: rows[0].number, monto: amount, alumnos: students, corte: fecha, sobre_limite: s.student_limit != null && students > s.student_limit },
      });
      olvidarEstado(s.fk_school_id);
    }
  }
  return { fecha, creadas, revisadas: subs.length };
}

export const codigoFactura = (n) => `F-${String(n).padStart(6, '0')}`;

// ─── Pagos ───────────────────────────────────────────────────────────────────

/** Saldo de una factura según sus pagos aprobados. */
export async function saldoFactura(client, invoiceId, { lock = false } = {}) {
  const inv = (await client.query(
    `SELECT id, fk_school_id, amount, status, number FROM platform_invoices WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`,
    [invoiceId],
  )).rows[0];
  if (!inv) return null;
  const pagado = (await client.query(
    `SELECT COALESCE(SUM(amount), 0)::numeric(10,2) AS p FROM platform_payments WHERE fk_invoice_id = $1 AND status = 'aprobado'`,
    [invoiceId],
  )).rows[0].p;
  return { ...inv, pagado, saldo: fromCents(Math.max(0, toCents(inv.amount) - toCents(pagado))) };
}

/**
 * Tras aprobar o anular un pago: marca la factura pagada o pendiente y, si el colegio ya no debe nada vencido,
 * lo reactiva (vencida → activa). Una suspensión manual no se levanta sola.
 */
export async function recalcularFactura(client, invoiceId, { userId = null, ip = null } = {}) {
  const f = await saldoFactura(client, invoiceId);
  if (!f || f.status === 'anulada') return f;
  const pagada = toCents(f.saldo) === 0;
  if (pagada && f.status !== 'pagada') {
    await client.query(`UPDATE platform_invoices SET status = 'pagada', paid_at = NOW() WHERE id = $1`, [invoiceId]);
  } else if (!pagada && f.status === 'pagada') {
    await client.query(`UPDATE platform_invoices SET status = 'pendiente', paid_at = NULL WHERE id = $1`, [invoiceId]);
  }
  const antes = (await client.query(`SELECT status FROM subscriptions WHERE fk_school_id = $1`, [f.fk_school_id])).rows[0]?.status;
  olvidarEstado(f.fk_school_id);
  const e = await estadoSuscripcion(client, f.fk_school_id);
  if (antes === 'vencida' && e.status === 'activa') {
    await auditSub(client, { schoolId: f.fk_school_id, userId, ip, action: 'reactivada_por_pago', detail: { factura: f.number } });
  }
  olvidarEstado(f.fk_school_id);
  return { ...f, status: pagada ? 'pagada' : 'pendiente' };
}

export { soles };
