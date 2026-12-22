import { Router } from 'express';
import { db } from '../config/db.js';
import { validate, checkIdParam } from '../middleware/validate.js';
import { requirePermission } from '../middleware/permissions.js';
import { sectionAttendanceSchema } from '../validation/schemas.js';

// Inicio del docente: solo ve sus propias secciones (las que tiene asignadas o de las que es tutor).
const router = Router();
router.param('id', checkIdParam);

// Docente de la sesión (su ficha en teacher, dentro de su colegio)
const teacherOf = async (req) => {
  const { rows } = await db.query(
    `SELECT t.id, p.name FROM users u
       JOIN people p ON p.id = u.fk_people_id
       JOIN teacher t ON t.fk_people_id = p.id
      WHERE u.id = $1 AND p.fk_school_id = $2
      LIMIT 1`,
    [req.auth.userId, req.auth.schoolId],
  );
  return rows[0] ?? null;
};

router.use(async (req, res, next) => {
  try {
    req.teacher = await teacherOf(req);
    if (!req.teacher) return res.status(403).json({ error: 'Esta sección es solo para docentes' });
    return next();
  } catch (err) {
    return next(err);
  }
});

// ¿El docente dicta en esta sección o es su tutor?
const canUseSection = async (teacherId, sectionId, schoolId) => {
  const { rowCount } = await db.query(
    `SELECT 1 FROM sections s
      WHERE s.id = $1 AND s.fk_school_id = $3
        AND (s.fk_tutor_id = $2
             OR EXISTS (SELECT 1 FROM teacher_subjects ts WHERE ts.section_id = s.id AND ts.teacher_id = $2))`,
    [sectionId, teacherId, schoolId],
  );
  return rowCount > 0;
};
const NOT_YOURS = { error: 'Esta sección no está entre tus secciones' };

// Alumnos con matrícula activa en la sección
const ACTIVE_STUDENTS = `
  SELECT st.id AS student_id, p.name, p.dni
    FROM enrollment e
    JOIN student st ON st.id = e.fk_student_id
    JOIN people p ON p.id = st.fk_people_id
   WHERE e.fk_section_id = $1 AND e.fk_school_id = $2 AND LOWER(e.status) = 'activo'`;

// Mis cursos y secciones
router.get('/inicio', async (req, res, next) => {
  try {
    const { rows } = await db.query(
      `WITH mias AS (
         SELECT ts.section_id, c.id AS course_id, c.name AS course_name
           FROM teacher_subjects ts JOIN courses c ON c.id = ts.course_id
          WHERE ts.teacher_id = $1 AND ts.fk_school_id = $2
         UNION
         SELECT s.id, NULL, NULL FROM sections s WHERE s.fk_tutor_id = $1 AND s.fk_school_id = $2
       )
       SELECT m.section_id, m.course_id, m.course_name,
              s.name AS section_name, d.name AS degree_name, l.name AS level_name,
              ap.name AS period_name, COALESCE(s.fk_tutor_id = $1, false) AS is_tutor,
              (SELECT COUNT(*)::int FROM enrollment e
                WHERE e.fk_section_id = s.id AND LOWER(e.status) = 'activo') AS students
         FROM mias m
         JOIN sections s ON s.id = m.section_id
         LEFT JOIN degrees d ON d.id = s.fk_degrees
         LEFT JOIN levels l ON l.id = d.fk_levels
         LEFT JOIN academic_periods ap ON ap.id = s.fk_academic_period_id
        ORDER BY d.name NULLS LAST, s.name, m.course_name NULLS FIRST`,
      [req.teacher.id, req.auth.schoolId],
    );
    // La fila de tutoría sin curso solo se muestra si no dicta ningún curso en esa sección
    const conCurso = new Set(rows.filter((r) => r.course_id).map((r) => r.section_id));
    const clases = rows.filter((r) => r.course_id || !conCurso.has(r.section_id));
    return res.json({ teacher: { id: req.teacher.id, name: req.teacher.name }, clases });
  } catch (err) {
    return next(err);
  }
});

// Lista de la sección con la asistencia del día
router.get('/secciones/:id/asistencia', requirePermission('asistencias.ver'), async (req, res, next) => {
  try {
    const date = String(req.query.date ?? '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'La fecha debe tener el formato AAAA-MM-DD' });
    if (!(await canUseSection(req.teacher.id, req.params.id, req.auth.schoolId))) return res.status(403).json(NOT_YOURS);

    const section = (await db.query(
      `SELECT s.id, s.name, d.name AS degree_name, l.name AS level_name
         FROM sections s LEFT JOIN degrees d ON d.id = s.fk_degrees LEFT JOIN levels l ON l.id = d.fk_levels
        WHERE s.id = $1`,
      [req.params.id],
    )).rows[0];
    const { rows } = await db.query(
      `SELECT a.student_id, a.name, a.dni, x.status
         FROM (${ACTIVE_STUDENTS}) a
         LEFT JOIN LATERAL (
           SELECT status FROM asistencias
            WHERE fk_student_id = a.student_id AND date = $3 AND fk_school_id = $2
            ORDER BY id DESC LIMIT 1
         ) x ON true
        ORDER BY a.name`,
      [req.params.id, req.auth.schoolId, date],
    );
    return res.json({ section, date, students: rows });
  } catch (err) {
    return next(err);
  }
});

// Guardar la asistencia del día: corrige el registro existente en vez de duplicarlo
router.put('/secciones/:id/asistencia', requirePermission('asistencias.crear'), validate(sectionAttendanceSchema), async (req, res, next) => {
  const client = await db.connect();
  try {
    if (!(await canUseSection(req.teacher.id, req.params.id, req.auth.schoolId))) return res.status(403).json(NOT_YOURS);
    const { date, registros } = req.body;

    const enrolled = new Set((await client.query(ACTIVE_STUDENTS, [req.params.id, req.auth.schoolId])).rows.map((r) => r.student_id));
    if (registros.some((r) => !enrolled.has(r.fk_student_id))) {
      return res.status(400).json({ error: 'Algún estudiante no está matriculado en esta sección' });
    }

    await client.query('BEGIN');
    let creados = 0; let actualizados = 0;
    for (const { fk_student_id, status } of registros) {
      const upd = await client.query(
        `UPDATE asistencias SET status = $1
          WHERE id = (SELECT id FROM asistencias WHERE fk_student_id = $2 AND date = $3 AND fk_school_id = $4 ORDER BY id DESC LIMIT 1)`,
        [status, fk_student_id, date, req.auth.schoolId],
      );
      if (upd.rowCount) { actualizados++; continue; }
      await client.query(
        `INSERT INTO asistencias (fk_student_id, date, status, fk_school_id) VALUES ($1, $2, $3, $4)`,
        [fk_student_id, date, status, req.auth.schoolId],
      );
      creados++;
    }
    await client.query('COMMIT');
    return res.json({ message: 'Asistencia guardada', creados, actualizados });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    return next(err);
  } finally {
    client.release();
  }
});

export default router;
