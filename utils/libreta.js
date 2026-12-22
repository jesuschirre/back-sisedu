// Libreta de notas de un estudiante en un periodo académico.
// La usan el apoderado (/api/apoderado/hijos/:id/libreta) y el personal (/api/libreta/:id).
// Quien llama ya comprobó el acceso al estudiante; aquí solo se filtra por colegio.

const round1 = (n) => Math.round(n * 10) / 10;
const avg = (list) => (list.length ? round1(list.reduce((a, b) => a + b, 0) / list.length) : null);

export const NOTA_APROBATORIA = 11;

export class LibretaError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * @param {import('pg').Pool} db
 * @param {number} schoolId
 * @param {number} studentId
 * @param {number|null} periodId  null = periodo de su matrícula vigente
 */
export async function buildLibreta(db, schoolId, studentId, periodId = null) {
  const student = (await db.query(
    `SELECT st.id, p.name, p.dni, st.state
       FROM student st JOIN people p ON p.id = st.fk_people_id
      WHERE st.id = $1 AND p.fk_school_id = $2`,
    [studentId, schoolId],
  )).rows[0];
  if (!student) throw new LibretaError(404, 'Estudiante no encontrado');

  // Periodos en los que el estudiante tiene matrícula o notas (para el selector)
  const { rows: periodos } = await db.query(
    `SELECT ap.id, ap.name, ap.year, ap.start_date, ap.end_date
       FROM academic_periods ap
      WHERE ap.fk_school_id = $2 AND ap.id IN (
              SELECT fk_academic_periods FROM enrollment WHERE fk_student_id = $1 AND fk_school_id = $2
              UNION
              SELECT fk_academic_periods FROM calificaciones WHERE fk_student_id = $1 AND fk_school_id = $2)
      ORDER BY ap.year DESC NULLS LAST, ap.start_date DESC NULLS LAST, ap.id DESC`,
    [studentId, schoolId],
  );

  if (periodId != null && !periodos.some((p) => p.id === periodId)) {
    throw new LibretaError(404, 'El estudiante no tiene matrícula ni notas en ese periodo');
  }

  // Matrícula del periodo pedido, o la vigente (activa y más reciente)
  const { rows: mats } = await db.query(
    `SELECT e.status, e.fk_academic_periods AS period_id, s.name AS section_name, d.name AS degree_name,
            l.name AS level_name, tp.name AS tutor_name
       FROM enrollment e
       LEFT JOIN academic_periods ap ON ap.id = e.fk_academic_periods
       LEFT JOIN sections s ON s.id = e.fk_section_id
       LEFT JOIN degrees d ON d.id = s.fk_degrees
       LEFT JOIN levels l ON l.id = d.fk_levels
       LEFT JOIN teacher t ON t.id = s.fk_tutor_id
       LEFT JOIN people tp ON tp.id = t.fk_people_id
      WHERE e.fk_student_id = $1 AND e.fk_school_id = $2 AND ($3::int IS NULL OR e.fk_academic_periods = $3)
      ORDER BY (LOWER(e.status) = 'activo') DESC, ap.year DESC NULLS LAST, e.date DESC NULLS LAST, e.id DESC
      LIMIT 1`,
    [studentId, schoolId, periodId],
  );
  const matricula = mats[0] ?? null;
  const period = periodos.find((p) => p.id === (periodId ?? matricula?.period_id)) ?? periodos[0] ?? null;

  const school = (await db.query(`SELECT name FROM school WHERE id = $1`, [schoolId])).rows[0];

  const base = {
    school: { name: school?.name ?? '' },
    student: { id: student.id, name: student.name, dni: student.dni, state: student.state },
    periodos: periodos.map(({ id, name, year }) => ({ id, name, year })),
    period: period ? { id: period.id, name: period.name, year: period.year } : null,
    matricula: matricula && matricula.period_id === period?.id ? {
      status: matricula.status,
      degree_name: matricula.degree_name,
      section_name: matricula.section_name,
      level_name: matricula.level_name,
      tutor_name: matricula.tutor_name,
    } : null,
    nota_aprobatoria: NOTA_APROBATORIA,
  };
  if (!period) {
    return { ...base, evaluaciones: [], cursos: [], promedio_general: null, asistencia: null };
  }

  // Bimestres / trimestres del periodo, numerados por fecha
  const { rows: evals } = await db.query(
    `SELECT id, tipo FROM periodos_evaluacion
      WHERE fk_academic_period_id = $1 AND fk_school_id = $2
      ORDER BY start_date, id`,
    [period.id, schoolId],
  );
  const evaluaciones = evals.map((e, i) => ({ id: e.id, label: `${e.tipo[0].toUpperCase()}${e.tipo.slice(1)} ${i + 1}` }));

  const { rows: notas } = await db.query(
    `SELECT c.id AS course_id, c.name AS course_name, g.fk_periodo_evaluacion AS eval_id, g.nota::float AS nota
       FROM calificaciones g JOIN courses c ON c.id = g.fk_course_id
      WHERE g.fk_student_id = $1 AND g.fk_school_id = $2 AND g.fk_academic_periods = $3
      ORDER BY c.name, g.id`,
    [studentId, schoolId, period.id],
  );

  const porCurso = new Map();
  for (const n of notas) {
    if (!porCurso.has(n.course_id)) porCurso.set(n.course_id, { course_id: n.course_id, course_name: n.course_name, todas: [], porEval: new Map() });
    const c = porCurso.get(n.course_id);
    c.todas.push(n.nota);
    const key = evaluaciones.some((e) => e.id === n.eval_id) ? n.eval_id : 'sin';
    if (!c.porEval.has(key)) c.porEval.set(key, []);
    c.porEval.get(key).push(n.nota);
  }
  const haySinEvaluacion = [...porCurso.values()].some((c) => c.porEval.has('sin'));
  if (haySinEvaluacion) evaluaciones.push({ id: null, label: 'Sin bimestre' });

  const cursos = [...porCurso.values()].map((c) => ({
    course_id: c.course_id,
    course_name: c.course_name,
    // Un promedio por cada columna de evaluaciones (null si no hay notas en ella)
    por_evaluacion: evaluaciones.map((e) => avg(c.porEval.get(e.id ?? 'sin') ?? [])),
    promedio: avg(c.todas),
  }));
  const promedio_general = avg(cursos.map((c) => c.promedio));

  // Asistencia dentro de las fechas del periodo (o de su año, si no tiene fechas)
  const { rows: asis } = await db.query(
    `SELECT d.status, COUNT(*)::int AS n FROM (
        SELECT DISTINCT ON (a.date) a.status
          FROM asistencias a, academic_periods ap
         WHERE ap.id = $3 AND a.fk_student_id = $1 AND a.fk_school_id = $2
           AND a.date >= COALESCE(ap.start_date, make_date(ap.year, 1, 1), '-infinity'::date)
           AND a.date <= COALESCE(ap.end_date, make_date(ap.year, 12, 31), 'infinity'::date)
         ORDER BY a.date, a.id DESC) d
      GROUP BY d.status`,
    [studentId, schoolId, period.id],
  );
  const asistencia = { presente: 0, tarde: 0, falta: 0, justificado: 0, total: 0, porcentaje: null };
  for (const r of asis) { asistencia[r.status] = r.n; asistencia.total += r.n; }
  if (asistencia.total) {
    // Asistió: presente o tardanza. Las faltas justificadas no cuentan en contra.
    const base = asistencia.total - asistencia.justificado;
    asistencia.porcentaje = base ? round1(((asistencia.presente + asistencia.tarde) / base) * 100) : 100;
  }

  return { ...base, evaluaciones, cursos, promedio_general, asistencia };
}
