import { Router } from 'express';
import { db } from '../config/db.js';
import { validate, checkIdParam } from '../middleware/validate.js';
import { platformSchoolCreateSchema, schoolStatusSchema } from '../validation/schemas.js';
import { applyRoleTemplates, DIRECTOR_TEMPLATE } from '../utils/roleTemplates.js';
import { createInvitation } from '../utils/invitations.js';
import { logAuthEvent } from '../utils/audit.js';
import { auditSub, PRUEBA_DIAS } from '../utils/suscripciones.js';

// Panel de plataforma: solo superadmin (ver app.js). Gestiona los colegios.
// Los usuarios y roles de un colegio concreto se gestionan en
// /api/platform/schools/:schoolId/users y /roles, que reutilizan las rutas del colegio.
const router = Router();
router.param('id', checkIdParam);

// Lista de colegios con su estado y cifras básicas
router.get('/schools', async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT s.id, s.name, s.slug, s.contact_email, s.status, s.created_at,
              (SELECT COUNT(*)::int FROM users u JOIN people p ON p.id = u.fk_people_id
                WHERE p.fk_school_id = s.id) AS users,
              (SELECT COUNT(*)::int FROM users u JOIN people p ON p.id = u.fk_people_id
                WHERE p.fk_school_id = s.id AND u.password_hash IS NULL) AS pending_users,
              (SELECT COUNT(*)::int FROM student st JOIN people p ON p.id = st.fk_people_id
                WHERE p.fk_school_id = s.id) AS students,
              (SELECT COUNT(*)::int FROM rol r WHERE r.fk_school_id = s.id) AS roles
         FROM school s
        ORDER BY s.created_at DESC NULLS LAST, s.id DESC`,
    );
    res.status(200).json(rows);
  } catch (error) {
    console.error('❌ Error al listar los colegios:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

router.get('/schools/:id', async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT id, name, slug, contact_email, status, created_at FROM school WHERE id = $1`,
      [req.params.id],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Colegio no encontrado' });
    res.status(200).json(rows[0]);
  } catch (error) {
    console.error('❌ Error al obtener el colegio:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

// Alta de colegio: crea el colegio, sus roles base y el director con una invitación.
// El superadmin nunca conoce la contraseña del director.
router.post('/schools', validate(platformSchoolCreateSchema), async (req, res) => {
  const { nameSchool, slugSchool, contactEmailSchool, name, dni, email, address, username, phone, channel } = req.body;
  const client = await db.connect();
  try {
    await client.query('BEGIN');

    const { rows: [school] } = await client.query(
      `INSERT INTO school (name, slug, contact_email) VALUES ($1, $2, $3)
       RETURNING id, name, slug, contact_email, status, created_at`,
      [nameSchool, slugSchool, contactEmailSchool],
    );

    const { created, roles } = await applyRoleTemplates(client, school.id);

    // Prueba gratis de 30 días con todos los módulos
    await client.query(`INSERT INTO subscriptions (fk_school_id, status, trial_ends_at) VALUES ($1, 'prueba', CURRENT_DATE + $2::int)`, [school.id, PRUEBA_DIAS]);
    await auditSub(client, { schoolId: school.id, userId: req.auth.userId, ip: req.ip, action: 'prueba_iniciada', detail: { dias: PRUEBA_DIAS } });

    const { rows: [person] } = await client.query(
      `INSERT INTO people (name, dni, email, address, phone, fk_school_id)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [name, dni, email, address ?? null, phone ?? null, school.id],
    );
    const { rows: [user] } = await client.query(
      `INSERT INTO users (username, password_hash, state, fk_people_id, email)
       VALUES ($1, NULL, 'activo', $2, $3) RETURNING id, username, email`,
      [username, person.id, email],
    );
    await client.query(
      `INSERT INTO user_rol (fk_user_id, fk_rol_id, fk_school_id) VALUES ($1, $2, $3)`,
      [user.id, roles[DIRECTOR_TEMPLATE.toLowerCase()], school.id],
    );

    const invitation = await createInvitation(client, user.id, req.auth.userId, channel);
    await client.query('COMMIT');

    await logAuthEvent({
      event: 'platform_school_created', success: true, userId: req.auth.userId, schoolId: school.id, req,
      metadata: { director_user_id: user.id, roles_created: created.map((r) => r.name), channel },
    });

    res.status(201).json({
      message: 'Colegio creado. Comparte el enlace de invitación con el director.',
      school,
      director: { user_id: user.id, person_id: person.id, name, username: user.username, email: user.email },
      roles_created: created,
      invitation,
    });
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.code === '23505') {
      return res.status(409).json({
        error: 'Ya existe un colegio con ese identificador, o el DNI, el correo o el usuario del director ya están registrados.',
      });
    }
    if (error.code === 'NO_PHONE') {
      return res.status(400).json({ error: 'Para enviar la invitación por WhatsApp escribe el celular' });
    }
    console.error('❌ Error al crear el colegio:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  } finally {
    client.release();
  }
});

// Suspender o reactivar. Un colegio inactivo no puede iniciar sesión (lo comprueba requireAuth
// en cada petición), pero sus datos se conservan.
router.patch('/schools/:id/status', validate(schoolStatusSchema), async (req, res) => {
  try {
    const { rows } = await db.query(
      `UPDATE school SET status = $1 WHERE id = $2 RETURNING id, name, status`,
      [req.body.status, req.params.id],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Colegio no encontrado' });

    await logAuthEvent({
      event: req.body.status === 'activo' ? 'platform_school_activated' : 'platform_school_suspended',
      success: true, userId: req.auth.userId, schoolId: rows[0].id, req,
    });
    res.status(200).json(rows[0]);
  } catch (error) {
    console.error('❌ Error al cambiar el estado del colegio:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

// "Agregar roles base": crea los roles de la plantilla que le falten al colegio.
// Los roles que ya tiene (aunque tengan otros permisos) no se tocan.
router.post('/schools/:id/role-templates', async (req, res) => {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const { rowCount } = await client.query(`SELECT 1 FROM school WHERE id = $1 FOR UPDATE`, [req.params.id]);
    if (rowCount === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Colegio no encontrado' });
    }
    const { created } = await applyRoleTemplates(client, Number(req.params.id));
    await client.query('COMMIT');

    if (created.length > 0) {
      await logAuthEvent({
        event: 'platform_role_templates_applied', success: true, userId: req.auth.userId,
        schoolId: Number(req.params.id), req, metadata: { roles_created: created.map((r) => r.name) },
      });
    }
    res.status(200).json({
      created,
      message: created.length > 0
        ? `Se agregaron ${created.length} rol(es): ${created.map((r) => r.name).join(', ')}.`
        : 'El colegio ya tenía todos los roles base.',
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('❌ Error al agregar los roles base:', error);
    res.status(500).json({ error: 'Error interno del servidor' });
  } finally {
    client.release();
  }
});

export default router;

// Para /api/platform/schools/:schoolId/users y /roles: el superadmin actúa sobre ESE colegio.
// Comprueba que el colegio existe y fija req.auth.schoolId; después scopeToSchool lo impone
// en la consulta y el cuerpo, igual que para un usuario del colegio.
export const actAsSchool = async (req, res, next) => {
  const schoolId = Number(req.params.schoolId);
  if (!Number.isInteger(schoolId) || schoolId <= 0) {
    return res.status(400).json({ error: 'El colegio no es válido' });
  }
  try {
    const { rowCount } = await db.query(`SELECT 1 FROM school WHERE id = $1`, [schoolId]);
    if (rowCount === 0) return res.status(404).json({ error: 'Colegio no encontrado' });
  } catch (error) {
    return next(error);
  }
  req.auth = { ...req.auth, schoolId };

  // Cada cambio que hace el superadmin en un colegio queda en la auditoría
  if (req.method !== 'GET') {
    res.on('finish', () => {
      logAuthEvent({
        event: 'platform_school_action', success: res.statusCode < 400, userId: req.auth.userId, schoolId, req,
        metadata: { method: req.method, path: req.originalUrl.split('?')[0], status: res.statusCode },
      });
    });
  }
  return next();
};
