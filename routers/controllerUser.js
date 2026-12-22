import { db } from "../config/db.js";
import { Router } from 'express';
import { refsBelongToSchool, INVALID_REFERENCE } from '../utils/tenant.js';
import { actorCanAssignRole, actorCoversUser, getUserPermissions, ESCALATION_ERROR, TARGET_ESCALATION_ERROR } from '../middleware/permissions.js';
import { createInvitation, createPasswordReset, revokePendingLinks } from '../utils/invitations.js';
import { logAuthEvent } from '../utils/audit.js';
import { isSystemRole, wouldLeaveSchoolWithoutAdmin, LAST_ADMIN_ERROR } from '../utils/admins.js';
import { validate, checkIdParam } from '../middleware/validate.js';
import { userCreateSchema, userUpdateSchema, invitationResendSchema, invitationSentSchema } from '../validation/schemas.js';

const router = Router();
router.param('id', checkIdParam);

// El login, la renovación y el logout están en routers/controllerAuth.js (/api/auth)

const normalizeEmail = (email) => (email && email.trim() !== '' ? email.trim().toLowerCase() : null);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;


router.get("/:id", async (req, res) => {
    try {
        const query = `SELECT u.id, u.username, u.email, u.state, u.last_access, u.fk_people_id
                         FROM users u JOIN people p ON p.id = u.fk_people_id
                        WHERE u.fk_people_id = $1 AND p.fk_school_id = $2`;

        const result = await db.query(query, [req.params.id, req.auth.schoolId]);

        if (result.rowCount === 0) {
            return res.status(404).json({ error: "Usuario no encontrado" });
        }

        res.status(200).json({ data: result.rows[0] });
    } catch (error) {
        console.error("❌ Error al obtener el usuario:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Obtener los usuarios de una escuela específica
router.get('/', async (req, res) => {
    try {
        // Extraemos idSchool de la URL
        const { idSchool } = req.query;

        if (!idSchool) {
            return res.status(400).json({ error: "Falta el parámetro idSchool en la URL" });
        }
        const query = `
            SELECT 
                t1.id AS person_id, 
                t1.name, 
                t1.dni, 
                t1.email, 
                t1.address,
                t1.phone,
                t2.id AS user_id, 
                t2.username, 
                t2.state,
                (t2.password_hash IS NULL) AS pending_invitation,
                inv.status AS invitation_status,
                inv.channel AS invitation_channel,
                inv.sent_at AS invitation_sent_at,
                inv.expires_at AS invitation_expires_at,
                t4.name AS role_name
            FROM people AS t1
            INNER JOIN users AS t2 
                ON t1.id = t2.fk_people_id
            LEFT JOIN user_rol AS t3 
                ON t2.id = t3.fk_user_id
            LEFT JOIN rol AS t4 
                ON t3.fk_rol_id = t4.id
            -- La invitación más reciente del usuario, con su estado
            LEFT JOIN LATERAL (
                SELECT i.status, i.channel, i.sent_at, i.expires_at
                  FROM invitations i
                 WHERE i.fk_user_id = t2.id
                 ORDER BY i.created_at DESC, i.id DESC
                 LIMIT 1
            ) AS inv ON true
            WHERE t1.fk_school_id = $1
            ORDER BY user_id DESC;
        `;
        
        const result = await db.query(query, [idSchool]);

        res.status(200).json(result.rows);

    } catch (error) {
        console.error("❌ Error al obtener los usuarios:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Crear Persona y Usuario
// Crear usuario por invitación: el admin no define la contraseña.
// El usuario queda pendiente (sin contraseña) hasta que abra el enlace y la defina.
router.post('/', validate(userCreateSchema), async (req, res) => {
    const client = await db.connect();

    try {
        const { name, dni, email, address, username, fk_rol, phone, channel } = req.body;
        if (!name || !dni || !username || !email || !fk_rol) {
            return res.status(400).json({ error: "Faltan datos obligatorios (name, dni, email, username, fk_rol)" });
        }
        const emailToSave = normalizeEmail(email);
        if (!EMAIL_RE.test(emailToSave) || emailToSave.length > 254) {
            return res.status(400).json({ error: "El correo no es válido" });
        }
        if (!(await refsBelongToSchool(db, req.auth.schoolId, { rol: fk_rol }))) {
            return res.status(400).json(INVALID_REFERENCE);
        }
        if (!(await actorCanAssignRole(req.auth, fk_rol))) {
            return res.status(403).json(ESCALATION_ERROR);
        }

        await client.query('BEGIN');

        const resPeople = await client.query(
            `INSERT INTO people (name, dni, email, address, phone, fk_school_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
            [name, dni, emailToSave, address || null, phone, req.auth.schoolId]
        );
        const newPersonId = resPeople.rows[0].id;

        // Sin contraseña: no puede iniciar sesión hasta aceptar la invitación
        const resUser = await client.query(
            `INSERT INTO users (username, password_hash, state, fk_people_id, email)
             VALUES ($1, NULL, 'activo', $2, $3)
             RETURNING id, username, email, state`,
            [username, newPersonId, emailToSave]
        );
        const userId = resUser.rows[0].id;

        await client.query(
            `INSERT INTO user_rol (fk_user_id, fk_rol_id, fk_school_id) VALUES ($1, $2, $3)`,
            [userId, fk_rol, req.auth.schoolId]
        );

        const invitation = await createInvitation(client, userId, req.auth.userId, channel);
        await client.query('COMMIT');

        await logAuthEvent({ event: 'invitation_created', success: true, userId, schoolId: req.auth.schoolId, req,
            metadata: { created_by: req.auth.userId, channel } });

        res.status(201).json({
            message: "Usuario creado. Comparte el enlace de invitación para que defina su contraseña.",
            data: { person_id: newPersonId, rol_id: fk_rol, ...resUser.rows[0], pending_invitation: true },
            invitation,
        });
    } catch (error) {
        await client.query('ROLLBACK');
        if (error.code === '23505') {
            return res.status(409).json({ error: "El DNI, el correo o el nombre de usuario ya se encuentran registrados." });
        }
        console.error("❌ Error al crear el usuario:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    } finally {
        client.release();
    }
});

// Usuario pendiente de este colegio, bloqueado para actualizar. null si no existe.
const findPendingUser = async (client, userId, schoolId) => {
    const { rows } = await client.query(
        `SELECT u.id, u.fk_people_id, (u.password_hash IS NULL) AS pending
           FROM users u JOIN people p ON p.id = u.fk_people_id
          WHERE u.id = $1 AND p.fk_school_id = $2
          FOR UPDATE OF u`,
        [userId, schoolId]
    );
    return rows[0] ?? null;
};

// Historial de invitaciones de un usuario, con su estado (pendiente, usada, expirada, revocada)
router.get('/:id/invitations', async (req, res) => {
    try {
        const { rows } = await db.query(
            `SELECT i.id::text AS id, i.channel, i.status, i.created_at, i.sent_at, i.used_at, i.expires_at, i.revoked_at,
                    cp.name AS created_by_name
               FROM invitations i
               JOIN users u ON u.id = i.fk_user_id
               JOIN people p ON p.id = u.fk_people_id
               LEFT JOIN users cu ON cu.id = i.created_by
               LEFT JOIN people cp ON cp.id = cu.fk_people_id
              WHERE i.fk_user_id = $1 AND p.fk_school_id = $2
              ORDER BY i.created_at DESC, i.id DESC`,
            [req.params.id, req.auth.schoolId]
        );
        res.status(200).json(rows);
    } catch (error) {
        console.error("❌ Error al obtener las invitaciones:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Reenviar: genera una invitación nueva por el canal elegido y revoca la anterior.
// Si se envía un celular, se guarda en la persona.
router.post('/:id/invitation', validate(invitationResendSchema), async (req, res) => {
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const user = await findPendingUser(client, req.params.id, req.auth.schoolId);
        if (!user) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: "Usuario no encontrado" });
        }
        if (!user.pending) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: "Este usuario ya activó su cuenta" });
        }
        if (req.body.phone) {
            await client.query(`UPDATE people SET phone = $1 WHERE id = $2`, [req.body.phone, user.fk_people_id]);
        }
        const invitation = await createInvitation(client, user.id, req.auth.userId, req.body.channel);
        await client.query('COMMIT');
        await logAuthEvent({ event: 'invitation_created', success: true, userId: user.id, schoolId: req.auth.schoolId, req,
            metadata: { created_by: req.auth.userId, resend: true, channel: req.body.channel } });
        res.status(201).json({ invitation });
    } catch (error) {
        await client.query('ROLLBACK');
        if (error.code === 'NO_PHONE') {
            return res.status(400).json({ error: "Para enviar la invitación por WhatsApp escribe el celular" });
        }
        console.error("❌ Error al generar la invitación:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    } finally {
        client.release();
    }
});

// Revocar: la invitación pendiente deja de servir. El usuario sigue pendiente hasta que se le reenvíe.
router.post('/:id/invitation/revoke', async (req, res) => {
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const user = await findPendingUser(client, req.params.id, req.auth.schoolId);
        if (!user) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: "Usuario no encontrado" });
        }
        const revoked = await revokePendingLinks(client, user.id, 'invitation');
        await client.query('COMMIT');
        if (revoked === 0) {
            return res.status(409).json({ error: "Este usuario no tiene una invitación pendiente" });
        }
        await logAuthEvent({ event: 'invitation_revoked', success: true, userId: user.id, schoolId: req.auth.schoolId, req,
            metadata: { revoked_by: req.auth.userId } });
        res.status(200).json({ message: "Invitación revocada. El enlace ya no sirve." });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error("❌ Error al revocar la invitación:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    } finally {
        client.release();
    }
});

// El administrador avisa que ya envió la invitación pendiente (abrió WhatsApp o copió el enlace):
// se guarda el canal usado y la fecha de envío.
router.post('/:id/invitation/sent', validate(invitationSentSchema), async (req, res) => {
    try {
        const { rows } = await db.query(
            `UPDATE auth_tokens t SET sent_at = NOW(), channel = $3
               FROM users u JOIN people p ON p.id = u.fk_people_id
              WHERE t.fk_user_id = u.id AND u.id = $1 AND p.fk_school_id = $2
                AND t.type = 'invitation' AND t.used_at IS NULL AND t.revoked_at IS NULL AND t.expires_at > NOW()
              RETURNING t.id::text AS id, t.channel, t.sent_at`,
            [req.params.id, req.auth.schoolId, req.body.channel]
        );
        if (rows.length === 0) {
            return res.status(404).json({ error: "Este usuario no tiene una invitación pendiente" });
        }
        res.status(200).json({ invitation: rows[0] });
    } catch (error) {
        console.error("❌ Error al registrar el envío de la invitación:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Generar un enlace para que un usuario ya activo defina una contraseña nueva (vence en 1 hora).
// Reemplaza a escribirle la contraseña: así nadie conoce la contraseña de otro.
// Va por POST, pero exige usuarios.editar (permit() ya exigió usuarios.crear por el método).
router.post('/:id/password-reset', async (req, res) => {
    const client = await db.connect();
    try {
        if (!req.auth.isSuperadmin) {
            req.auth.permissions ??= await getUserPermissions(req.auth.userId, req.auth.schoolId);
            if (!req.auth.permissions.includes('usuarios.editar')) {
                return res.status(403).json({ error: 'No tienes permiso para realizar esta acción' });
            }
        }
        if (Number(req.params.id) === req.auth.userId) {
            return res.status(403).json({ error: "Cambia tu propia contraseña desde Configuración" });
        }
        await client.query('BEGIN');
        const { rows } = await client.query(
            `SELECT u.id, (u.password_hash IS NULL) AS pending, u.state
               FROM users u JOIN people p ON p.id = u.fk_people_id
              WHERE u.id = $1 AND p.fk_school_id = $2
              FOR UPDATE OF u`,
            [req.params.id, req.auth.schoolId]
        );
        if (rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: "Usuario no encontrado" });
        }
        if (rows[0].pending) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: "Este usuario aún no activó su cuenta: genera un enlace de invitación" });
        }
        if (rows[0].state !== 'activo') {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: "El usuario está inactivo" });
        }
        if (!(await actorCoversUser(req.auth, rows[0].id, client))) {
            await client.query('ROLLBACK');
            return res.status(403).json(TARGET_ESCALATION_ERROR);
        }
        const reset = await createPasswordReset(client, rows[0].id, req.auth.userId);
        await client.query('COMMIT');
        await logAuthEvent({ event: 'password_reset_requested', success: true, userId: rows[0].id, schoolId: req.auth.schoolId, req,
            metadata: { created_by: req.auth.userId, by_admin: true } });
        res.status(201).json({ reset });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error("❌ Error al generar el enlace de restablecimiento:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    } finally {
        client.release();
    }
});

// Actualizar Persona y Usuario
router.put('/:id', validate(userUpdateSchema), async (req, res) => {
    const client = await db.connect();

    try {
        const userId = req.params.id;

        // Nadie cambia su propio rol ni su estado desde aquí: los datos propios van por PUT /api/auth/me
        if (Number(userId) === req.auth.userId) {
            return res.status(403).json({ error: "Edita tus propios datos desde Configuración" });
        }

        const { name, dni, email, address, username, state, fk_rol, password, phone } = req.body;

        // Las contraseñas ajenas ya no se escriben: se genera un enlace de restablecimiento
        if (password) {
            return res.status(400).json({ error: "Para cambiar la contraseña de otro usuario, genera un enlace de restablecimiento" });
        }

        if (!name || !dni || !username) {
            return res.status(400).json({ error: "Faltan datos obligatorios (name, dni, username)" });
        }
        if (!(await refsBelongToSchool(db, req.auth.schoolId, { rol: fk_rol }))) {
            return res.status(400).json(INVALID_REFERENCE);
        }
        if (fk_rol && !(await actorCanAssignRole(req.auth, fk_rol))) {
            return res.status(403).json(ESCALATION_ERROR);
        }

        await client.query('BEGIN');

        const findUser = await client.query(
            `SELECT u.fk_people_id FROM users u JOIN people p ON p.id = u.fk_people_id WHERE u.id = $1 AND p.fk_school_id = $2`,
            [userId, req.auth.schoolId]
        );
        
        if (findUser.rowCount === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: "Usuario no encontrado" });
        }
        
        if (!(await actorCoversUser(req.auth, userId, client))) {
            await client.query('ROLLBACK');
            return res.status(403).json(TARGET_ESCALATION_ERROR);
        }

        // Si deja de ser administrador activo (se desactiva o se le cambia el rol de administrador),
        // el colegio debe seguir teniendo al menos uno
        const pierdeAdmin = state !== 'activo' || (fk_rol && !(await isSystemRole(client, fk_rol)));
        if (pierdeAdmin && await wouldLeaveSchoolWithoutAdmin(client, Number(userId), req.auth.schoolId)) {
            await client.query('ROLLBACK');
            return res.status(409).json(LAST_ADMIN_ERROR);
        }

        const personId = findUser.rows[0].fk_people_id;
        const emailToSave = normalizeEmail(email);

        // Se actualiza la tabla people
        const queryUpdatePeople = `
            UPDATE people 
            SET name = $1, dni = $2, email = $3, address = $4
            WHERE id = $5;
        `;
        await client.query(queryUpdatePeople, [name, dni, emailToSave, address, personId]);
        if (phone !== undefined) {
            await client.query(`UPDATE people SET phone = $1 WHERE id = $2`, [phone, personId]);
        }

        // Se actualiza la tabla users
        const resultUser = await client.query(
            `UPDATE users SET username = $1, state = $2, email = $4
              WHERE id = $3
              RETURNING id, username, email, state`,
            [username, state, userId, emailToSave]
        );
        // Si se desactiva al usuario, se cierran sus sesiones
        await client.query(
            `UPDATE refresh_tokens SET revoked_at = NOW()
              WHERE fk_user_id = $1 AND revoked_at IS NULL
                AND EXISTS (SELECT 1 FROM users WHERE id = $1 AND state <> 'activo')`,
            [userId]
        );
        if (fk_rol) {
            const queryUpdateRol = `
                UPDATE user_rol 
                SET fk_rol_id = $1
                WHERE fk_user_id = $2;
            `;
            await client.query(queryUpdateRol, [fk_rol, userId]);
        }

        await client.query('COMMIT');

        res.status(200).json({
            message: "Usuario actualizado correctamente",
            data: {
                ...resultUser.rows[0],
                rol_id: fk_rol || "Mantenido sin cambios"
            }
        });

    } catch (error) {
        await client.query('ROLLBACK');
        
        if (error.code === '23505') {
            return res.status(409).json({ error: "El DNI o el nombre de usuario ya se encuentran registrados por otra persona." });
        }

        console.error("❌ Error al actualizar el usuario:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    } finally {
        client.release();
    }
});

// Eliminar Usuario
router.delete('/:id', async (req, res) => {
    try {
        const peopleId = req.params.id;

        // Nadie puede borrarse a sí mismo (dejaría el colegio sin quien lo administre)
        const self = await db.query(`SELECT 1 FROM users WHERE id = $1 AND fk_people_id = $2`, [req.auth.userId, peopleId]);
        if (self.rowCount > 0) {
            return res.status(403).json({ error: "No puedes eliminar tu propio usuario" });
        }

        const target = await db.query(
            `SELECT u.id FROM users u JOIN people p ON p.id = u.fk_people_id WHERE p.id = $1 AND p.fk_school_id = $2`,
            [peopleId, req.auth.schoolId]
        );
        if (target.rowCount > 0 && !(await actorCoversUser(req.auth, target.rows[0].id))) {
            return res.status(403).json(TARGET_ESCALATION_ERROR);
        }
        if (target.rowCount > 0 && await wouldLeaveSchoolWithoutAdmin(db, target.rows[0].id, req.auth.schoolId)) {
            return res.status(409).json(LAST_ADMIN_ERROR);
        }

        const queryDelete = `
            DELETE FROM people
            WHERE id = $1 AND fk_school_id = $2
            RETURNING *;
        `;
        
        const result = await db.query(queryDelete, [peopleId, req.auth.schoolId]);

        if (result.rowCount === 0) {
            return res.status(404).json({ error: "Usuario no encontrado" });
        }

        res.status(200).json({
            message: "Usuario eliminado con éxito",
            data: result.rows[0]
        });

    } catch (error) {
        console.error("❌ Error al eliminar el usuario:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

export default router;