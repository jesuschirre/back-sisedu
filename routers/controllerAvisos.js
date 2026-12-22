import { Router } from 'express';
import { db } from '../config/db.js';
import { validate, checkIdParam } from '../middleware/validate.js';
import { requirePermission, getUserPermissions } from '../middleware/permissions.js';
import { refsBelongToSchool, INVALID_REFERENCE } from '../utils/tenant.js';
import { announcementSchema } from '../validation/schemas.js';

// Avisos del colegio.
// - GET /mios: los avisos que le tocan a quien pregunta (cualquier usuario del colegio).
// - GET /, POST, PUT, DELETE: gestión, con los permisos avisos.*.
const router = Router();
router.param('id', checkIdParam);

const COLUMNS = `
  a.id, a.title, a.body, a.important, a.audience, a.fk_section_id,
  CASE WHEN s.id IS NULL THEN NULL ELSE TRIM(CONCAT(d.name, ' ', s.name)) END AS section_label,
  ap.name AS section_period,
  ap2.name AS author_name,
  a.created_at, a.updated_at`;
const FROM = `
  FROM announcements a
  LEFT JOIN sections s ON s.id = a.fk_section_id
  LEFT JOIN degrees d ON d.id = s.fk_degrees
  LEFT JOIN academic_periods ap ON ap.id = s.fk_academic_period_id
  LEFT JOIN users au ON au.id = a.created_by
  LEFT JOIN people ap2 ON ap2.id = au.fk_people_id`;

const parseLimit = (raw) => {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? Math.min(n, 100) : 100;
};

// Avisos que le tocan al usuario: quien puede ver avisos los ve todos;
// el resto, los de todo el colegio, los de su grupo (apoderados / personal) y los de sus secciones.
router.get('/mios', async (req, res, next) => {
  try {
    const { userId, schoolId, isSuperadmin } = req.auth;
    const permisos = isSuperadmin ? null : await getUserPermissions(userId, schoolId);
    const veTodo = isSuperadmin || permisos.includes('avisos.ver');
    const persona = (await db.query(
      `SELECT u.fk_people_id AS pid,
              EXISTS (SELECT 1 FROM parent pa WHERE pa.fk_people_id = u.fk_people_id) AS es_apoderado,
              EXISTS (SELECT 1 FROM teacher t WHERE t.fk_people_id = u.fk_people_id)
                OR EXISTS (SELECT 1 FROM staff st WHERE st.fk_people_id = u.fk_people_id) AS tiene_ficha
         FROM users u WHERE u.id = $1`,
      [userId],
    )).rows[0];
    const pid = persona?.pid ?? null;
    // Personal: docente, personal administrativo o cualquiera con permisos de rol
    const esPersonal = Boolean(persona?.tiene_ficha) || Boolean(permisos?.length);

    const { rows } = await db.query(
      `SELECT ${COLUMNS} ${FROM}
        WHERE a.fk_school_id = $1 AND (
              $2::bool
           OR a.audience = 'todos'
           OR (a.audience = 'apoderados' AND $3::bool)
           OR (a.audience = 'personal' AND $4::bool)
           OR (a.audience = 'seccion' AND a.fk_section_id IN (
                SELECT e.fk_section_id FROM enrollment e
                  JOIN student_parent sp ON sp.fk_student_id = e.fk_student_id
                  JOIN parent pa ON pa.id = sp.fk_parent_id
                 WHERE pa.fk_people_id = $5 AND LOWER(e.status) = 'activo' AND e.fk_section_id IS NOT NULL
                UNION
                SELECT s2.id FROM sections s2 JOIN teacher t ON t.id = s2.fk_tutor_id WHERE t.fk_people_id = $5
                UNION
                SELECT ts.section_id FROM teacher_subjects ts JOIN teacher t ON t.id = ts.teacher_id WHERE t.fk_people_id = $5)))
        ORDER BY a.created_at DESC, a.id DESC
        LIMIT $6`,
      [schoolId, veTodo, Boolean(persona?.es_apoderado), esPersonal, pid, parseLimit(req.query.limit)],
    );
    res.status(200).json({ data: rows });
  } catch (err) {
    next(err);
  }
});

router.get('/', requirePermission('avisos.ver'), async (req, res, next) => {
  try {
    const { rows } = await db.query(
      `SELECT ${COLUMNS} ${FROM} WHERE a.fk_school_id = $1 ORDER BY a.created_at DESC, a.id DESC`,
      [req.auth.schoolId],
    );
    res.status(200).json({ data: rows });
  } catch (err) {
    next(err);
  }
});

const sectionOk = (schoolId, sectionId) =>
  refsBelongToSchool(db, schoolId, { sections: sectionId });

router.post('/', requirePermission('avisos.crear'), validate(announcementSchema), async (req, res, next) => {
  try {
    const { title, body, important, audience, fk_section_id } = req.body;
    if (!(await sectionOk(req.auth.schoolId, fk_section_id))) return res.status(400).json(INVALID_REFERENCE);
    const { rows } = await db.query(
      `INSERT INTO announcements (fk_school_id, title, body, important, audience, fk_section_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [req.auth.schoolId, title, body, important, audience, fk_section_id, req.auth.userId],
    );
    res.status(201).json({ message: 'Aviso publicado', id: rows[0].id });
  } catch (err) {
    next(err);
  }
});

router.put('/:id', requirePermission('avisos.editar'), validate(announcementSchema), async (req, res, next) => {
  try {
    const { title, body, important, audience, fk_section_id } = req.body;
    if (!(await sectionOk(req.auth.schoolId, fk_section_id))) return res.status(400).json(INVALID_REFERENCE);
    const { rowCount } = await db.query(
      `UPDATE announcements
          SET title = $1, body = $2, important = $3, audience = $4, fk_section_id = $5, updated_at = NOW()
        WHERE id = $6 AND fk_school_id = $7`,
      [title, body, important, audience, fk_section_id, req.params.id, req.auth.schoolId],
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Aviso no encontrado' });
    res.status(200).json({ message: 'Aviso actualizado' });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', requirePermission('avisos.eliminar'), async (req, res, next) => {
  try {
    const { rowCount } = await db.query(
      `DELETE FROM announcements WHERE id = $1 AND fk_school_id = $2`,
      [req.params.id, req.auth.schoolId],
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Aviso no encontrado' });
    res.status(200).json({ message: 'Aviso eliminado' });
  } catch (err) {
    next(err);
  }
});

export default router;
