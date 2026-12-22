import express, { Router } from 'express';
import { db } from '../config/db.js';
import { buildLibreta, LibretaError } from '../utils/libreta.js';
import {
  PagoError, VOUCHER_MAX_BYTES, VOUCHER_TYPES, audit, buildAccount, buildReceipt, detectVoucherType, toCents,
} from '../utils/pagos.js';
import { parentPaymentQuerySchema } from '../validation/schemas.js';
import { requireModule } from '../middleware/suscripcion.js';

// Inicio del apoderado: solo ve a los estudiantes vinculados a él (student_parent).
// No usa permisos de rol: el servidor comprueba en cada petición que el estudiante es su hijo.
const router = Router();

const NOT_LINKED = { error: 'Este estudiante no está vinculado a tu cuenta' };

// Apoderado de la sesión (su ficha en parent, dentro de su colegio)
router.use(async (req, res, next) => {
  try {
    const { rows } = await db.query(
      `SELECT pa.id, p.name FROM users u
         JOIN people p ON p.id = u.fk_people_id
         JOIN parent pa ON pa.fk_people_id = p.id
        WHERE u.id = $1 AND p.fk_school_id = $2
        LIMIT 1`,
      [req.auth.userId, req.auth.schoolId],
    );
    if (rows.length === 0) return res.status(403).json({ error: 'Esta sección es solo para apoderados' });
    req.parent = rows[0];
    return next();
  } catch (err) {
    return next(err);
  }
});

// Módulos del plan del colegio: sin «pagos» no hay estado de cuenta; sin «libretas», no hay libreta
router.use(['/hijos/:studentId/cuenta', '/hijos/:studentId/pagos', '/hijos/:studentId/recibos'], requireModule('pagos'));
router.use('/hijos/:studentId/libreta', requireModule('libretas'));

// Comprueba que el estudiante es hijo del apoderado de la sesión
router.param('studentId', async (req, res, next, value) => {
  const studentId = Number(value);
  if (!Number.isInteger(studentId) || studentId <= 0) return res.status(400).json({ error: 'El estudiante no es válido' });
  try {
    const { rowCount } = await db.query(
      `SELECT 1 FROM student_parent sp
         JOIN student st ON st.id = sp.fk_student_id
         JOIN people p ON p.id = st.fk_people_id
        WHERE sp.fk_parent_id = $1 AND sp.fk_student_id = $2 AND p.fk_school_id = $3`,
      [req.parent.id, studentId, req.auth.schoolId],
    );
    if (rowCount === 0) return res.status(403).json(NOT_LINKED);
    req.studentId = studentId;
    return next();
  } catch (err) {
    return next(err);
  }
});

// Matrícula vigente de un estudiante: la activa más reciente (o la última, si no hay activa)
const CURRENT_ENROLLMENT = `
  LEFT JOIN LATERAL (
    SELECT e.status AS enrollment_status, ap.id AS period_id, ap.name AS period_name, ap.year AS period_year,
           s.id AS section_id, s.name AS section_name, d.name AS degree_name, l.name AS level_name,
           tp.name AS tutor_name
      FROM enrollment e
      LEFT JOIN academic_periods ap ON ap.id = e.fk_academic_periods
      LEFT JOIN sections s ON s.id = e.fk_section_id
      LEFT JOIN degrees d ON d.id = s.fk_degrees
      LEFT JOIN levels l ON l.id = d.fk_levels
      LEFT JOIN teacher t ON t.id = s.fk_tutor_id
      LEFT JOIN people tp ON tp.id = t.fk_people_id
     WHERE e.fk_student_id = st.id AND e.fk_school_id = $2
     ORDER BY (LOWER(e.status) = 'activo') DESC, ap.year DESC NULLS LAST, e.date DESC NULLS LAST, e.id DESC
     LIMIT 1
  ) m ON true`;

// Mis hijos, con su matrícula vigente
router.get('/hijos', async (req, res, next) => {
  try {
    const { rows } = await db.query(
      `SELECT st.id AS student_id, p.name, p.dni, st.state, m.*
         FROM student_parent sp
         JOIN student st ON st.id = sp.fk_student_id
         JOIN people p ON p.id = st.fk_people_id
         ${CURRENT_ENROLLMENT}
        WHERE sp.fk_parent_id = $1 AND p.fk_school_id = $2
        ORDER BY p.name`,
      [req.parent.id, req.auth.schoolId],
    );
    res.status(200).json({ parent: { name: req.parent.name }, hijos: rows });
  } catch (err) {
    next(err);
  }
});

// Notas por curso en el periodo de su matrícula vigente (o en ?period=<id>)
router.get('/hijos/:studentId/notas', async (req, res, next) => {
  try {
    let periodId = req.query.period ? Number(req.query.period) : null;
    if (req.query.period && (!Number.isInteger(periodId) || periodId <= 0)) {
      return res.status(400).json({ error: 'El periodo no es válido' });
    }
    if (!periodId) {
      const { rows } = await db.query(
        `SELECT m.period_id FROM student st ${CURRENT_ENROLLMENT} WHERE st.id = $1`,
        [req.studentId, req.auth.schoolId],
      );
      periodId = rows[0]?.period_id ?? null;
    }
    const period = periodId
      ? (await db.query(`SELECT id, name, year FROM academic_periods WHERE id = $1 AND fk_school_id = $2`, [periodId, req.auth.schoolId])).rows[0] ?? null
      : null;

    const { rows } = await db.query(
      `SELECT c.id AS course_id, c.name AS course_name, g.id, g.nota::float AS nota, g.tipo_evaluacion,
              pe.tipo AS eval_tipo,
              (SELECT COUNT(*)::int FROM periodos_evaluacion pe2
                WHERE pe2.fk_academic_period_id = pe.fk_academic_period_id AND pe2.start_date <= pe.start_date) AS eval_numero
         FROM calificaciones g
         JOIN courses c ON c.id = g.fk_course_id
         LEFT JOIN periodos_evaluacion pe ON pe.id = g.fk_periodo_evaluacion
        WHERE g.fk_student_id = $1 AND g.fk_school_id = $2 AND ($3::int IS NULL OR g.fk_academic_periods = $3)
        ORDER BY c.name, pe.start_date NULLS LAST, g.id`,
      [req.studentId, req.auth.schoolId, period?.id ?? null],
    );

    const cursos = [];
    for (const row of rows) {
      let curso = cursos.find((c) => c.course_id === row.course_id);
      if (!curso) {
        curso = { course_id: row.course_id, course_name: row.course_name, notas: [] };
        cursos.push(curso);
      }
      curso.notas.push({
        id: row.id,
        nota: row.nota,
        tipo_evaluacion: row.tipo_evaluacion,
        periodo: row.eval_tipo ? `${row.eval_tipo[0].toUpperCase()}${row.eval_tipo.slice(1)} ${row.eval_numero}` : null,
      });
    }
    for (const curso of cursos) {
      const suma = curso.notas.reduce((acc, n) => acc + n.nota, 0);
      curso.promedio = Math.round((suma / curso.notas.length) * 10) / 10;
    }
    res.status(200).json({ period, cursos });
  } catch (err) {
    next(err);
  }
});

// Asistencia de un mes (?mes=AAAA-MM; por defecto el mes actual)
router.get('/hijos/:studentId/asistencia', async (req, res, next) => {
  try {
    const mes = req.query.mes ?? new Date().toISOString().slice(0, 7);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(mes))) {
      return res.status(400).json({ error: 'El mes debe tener el formato AAAA-MM' });
    }
    // Si un día tiene varios registros (datos antiguos), vale el último
    const { rows } = await db.query(
      `SELECT DISTINCT ON (a.date) to_char(a.date, 'YYYY-MM-DD') AS date, a.status
         FROM asistencias a
        WHERE a.fk_student_id = $1 AND a.fk_school_id = $2
          AND a.date >= to_date($3, 'YYYY-MM') AND a.date < to_date($3, 'YYYY-MM') + interval '1 month'
        ORDER BY a.date, a.id DESC`,
      [req.studentId, req.auth.schoolId, mes],
    );
    const resumen = { presente: 0, tarde: 0, falta: 0, justificado: 0 };
    for (const d of rows) resumen[d.status] += 1;
    res.status(200).json({ mes, dias: rows, resumen });
  } catch (err) {
    next(err);
  }
});

// Libreta de notas del hijo (?period=<id>; por defecto el de su matrícula vigente)
router.get('/hijos/:studentId/libreta', async (req, res, next) => {
  try {
    const periodId = req.query.period ? Number(req.query.period) : null;
    if (req.query.period && (!Number.isInteger(periodId) || periodId <= 0)) {
      return res.status(400).json({ error: 'El periodo no es válido' });
    }
    res.status(200).json(await buildLibreta(db, req.auth.schoolId, req.studentId, periodId));
  } catch (err) {
    if (err instanceof LibretaError) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

// ─── Pagos del hijo ──────────────────────────────────────────────────────────

const pagoError = (err, res, next) => {
  if (err instanceof PagoError) return res.status(err.status).json({ error: err.message });
  if (err.code === '23505' && String(err.constraint).includes('payments_operation')) {
    return res.status(409).json({ error: 'Ese número de operación ya fue registrado. Revisa el número o comunícate con el colegio.' });
  }
  return next(err);
};

// Estado de cuenta: cuotas, saldos, vencimientos, pagos (con su estado y motivo de rechazo) y recibos
router.get('/hijos/:studentId/cuenta', async (req, res, next) => {
  try {
    res.json(await buildAccount(db, { schoolId: req.auth.schoolId, studentId: req.studentId, includeVoided: false }));
  } catch (err) {
    pagoError(err, res, next);
  }
});

// Subir un voucher: el cuerpo es la imagen o el PDF; monto, método y nro. de operación van en la URL.
// El pago queda "por validar" y no se aplica a ninguna cuota hasta que el colegio lo apruebe.
const rawVoucher = express.raw({ type: VOUCHER_TYPES, limit: VOUCHER_MAX_BYTES });
const readVoucher = (req, res, next) => rawVoucher(req, res, (err) => {
  if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'El voucher no puede pesar más de 2 MB' });
  return next(err);
});

router.post('/hijos/:studentId/pagos', readVoucher, async (req, res, next) => {
  try {
    const parsed = parentPaymentQuerySchema.safeParse(req.query);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      return res.status(415).json({ error: 'Adjunta el voucher: una imagen (PNG, JPG o WebP) o un PDF' });
    }
    const mime = detectVoucherType(req.body);
    if (!mime) return res.status(400).json({ error: 'El voucher debe ser una imagen PNG, JPG o WebP, o un PDF' });
    const q = parsed.data;
    const schoolId = req.auth.schoolId;

    const account = await buildAccount(db, { schoolId, studentId: req.studentId, includeVoided: false });
    const libre = toCents(account.totales.saldo) - toCents(account.totales.por_validar);
    if (toCents(q.amount) > libre) {
      return res.status(400).json({ error: libre > 0
        ? `El monto supera lo que queda por pagar (S/ ${(libre / 100).toFixed(2)}, descontando los pagos por validar)`
        : 'No hay cuotas pendientes por pagar' });
    }

    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        `INSERT INTO payments (fk_school_id, fk_student_id, amount, method, operation_number, paid_at, voucher, voucher_mime,
                               status, source, registered_by)
         VALUES ($1, $2, $3, $4, $5, COALESCE($6::date, CURRENT_DATE), $7, $8, 'por_validar', 'apoderado', $9) RETURNING id`,
        [schoolId, req.studentId, q.amount, q.method, q.operation_number, q.paid_at, req.body, mime, req.auth.userId],
      );
      await audit(client, { schoolId, userId: req.auth.userId, action: 'voucher_subido', paymentId: rows[0].id, detail: { amount: q.amount, method: q.method }, ip: req.ip });
      await client.query('COMMIT');
      res.status(201).json({ message: 'Recibimos tu voucher. El colegio lo revisará pronto.', id: rows[0].id });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    pagoError(err, res, next);
  }
});

router.get('/hijos/:studentId/pagos/:paymentId/voucher', async (req, res, next) => {
  try {
    if (!/^[1-9]\d{0,9}$/.test(req.params.paymentId)) return res.status(400).json({ error: 'Identificador inválido' });
    const v = (await db.query(
      `SELECT voucher, voucher_mime FROM payments WHERE id = $1 AND fk_school_id = $2 AND fk_student_id = $3`,
      [req.params.paymentId, req.auth.schoolId, req.studentId],
    )).rows[0];
    if (!v?.voucher) return res.status(404).json({ error: 'Este pago no tiene voucher' });
    res.set({ 'Content-Type': v.voucher_mime, 'Content-Disposition': 'inline', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    res.send(v.voucher);
  } catch (err) {
    next(err);
  }
});

router.get('/hijos/:studentId/recibos/:paymentId', async (req, res, next) => {
  try {
    if (!/^[1-9]\d{0,9}$/.test(req.params.paymentId)) return res.status(400).json({ error: 'Identificador inválido' });
    const data = await buildReceipt(db, { schoolId: req.auth.schoolId, paymentId: Number(req.params.paymentId), studentId: req.studentId });
    res.json({ data, whatsapp: [] });
  } catch (err) {
    pagoError(err, res, next);
  }
});

export default router;
