import { Router } from "express";
import { refsBelongToSchool, INVALID_REFERENCE } from "../utils/tenant.js";
import { db } from "../config/db.js";
import { validate, checkIdParam } from '../middleware/validate.js';
import { parentCreateSchema, parentUpdateSchema, parentAccountSchema } from '../validation/schemas.js';
import { requirePermission, actorCanAssignRole, ESCALATION_ERROR } from '../middleware/permissions.js';
import { createInvitation } from '../utils/invitations.js';
import { logAuthEvent } from '../utils/audit.js';
import { ROLE_TEMPLATES } from '../utils/roleTemplates.js';

const router = Router();
router.param('id', checkIdParam);

// Obtener parientes y sus estudiantes vinculados por escuela
router.get("/", async (req, res) => {
    try {
        const { fk_school_id } = req.query;

        if (!fk_school_id) {
            return res.status(400).json({ error: "Falta el parámetro fk_school_id en la URL" });
        }
        
        const query = `
            SELECT
                t1.id AS person_id, 
                t1.name AS parent_name, 
                t1.dni AS parent_dni, 
                t1.email, 
                t1.address,
                t1.name,
                t1.dni,
                t2.id AS parent_id, 
                t2.occupation,
                t4.id AS student_id,
                t5.name AS student_name,
                t5.dni AS student_dni,
                t1.phone,
                u.id AS user_id,
                (u.id IS NOT NULL AND u.password_hash IS NULL) AS account_pending
            FROM people AS t1
            INNER JOIN parent AS t2 ON t1.id = t2.fk_people_id
            LEFT JOIN users AS u ON u.fk_people_id = t1.id
            INNER JOIN student_parent AS t3 ON t2.id = t3.fk_parent_id
            INNER JOIN student AS t4 ON t3.fk_student_id = t4.id
            INNER JOIN people AS t5 ON t4.fk_people_id = t5.id
            WHERE t1.fk_school_id = $1
            ORDER BY t2.id DESC;
        `;

        const result = await db.query(query, [fk_school_id]);
        
        res.status(200).json({
            data: result.rows
        });
    } catch (error) {
        console.error("❌ Error al obtener los parientes: ", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Crear Persona, Pariente y Relación
router.post ("/", validate(parentCreateSchema), async (req , res) => {
    const client = await db.connect();
    
    try {
        const {name, dni, email, address, fk_school_id, occupation, studentId} = req.body;

        // Validamos también que venga el studentId
        if (!name || !dni || !fk_school_id || !studentId) {
            return res.status(400).json({ error: "Faltan datos obligatorios (name, dni, fk_school_id, studentId)" });
        }
        if (!(await refsBelongToSchool(db, req.auth.schoolId, { student: studentId }))) {
            return res.status(400).json(INVALID_REFERENCE);
        }
        
        await client.query("BEGIN");
        const emailToSave = email && email.trim() !== "" ? email : null;
        // Se inserta en la tabla people
        const queryPeople = `
            INSERT INTO people (name, dni, email, address, fk_school_id)
            VALUES ($1, $2, $3, $4, $5)
            RETURNING id;
        `;
        const resPeople = await client.query(queryPeople, [name, dni, emailToSave, address, fk_school_id]);
        const newPersonId = resPeople.rows[0].id;

        // Insertar en la tabla parent
        const queryParent = `
            INSERT INTO parent (occupation, fk_people_id)
            VALUES ($1, $2)
            RETURNING *;
        `;
        const resParent = await client.query(queryParent, [occupation, newPersonId]);
        const idParent = resParent.rows[0].id;
        
        // Se vincula al estudiante con este apoderado en la tabla intermedia
        const querystudentparent = `
            INSERT INTO student_parent (fk_parent_id, fk_student_id)
            VALUES ($1, $2)
            RETURNING *;
        `;
        const resStudentParent = await client.query(querystudentparent, [idParent, studentId]);

        await client.query('COMMIT');
        
        res.status(201).json({
            message: "Apoderado creado y vinculado con éxito",
            data: {
                person_id: newPersonId,
                parent: resParent.rows[0],
                relation: resStudentParent.rows[0]
            }
        });
        
    } catch (error) {
        await client.query('ROLLBACK');
        console.error("❌ Error al crear el apoderado: ", error);
        res.status(500).json({ error: "Error interno del servidor" });
    } finally {
        client.release();
    }
});

// Actualizar Persona y Pariente
router.put('/:id', validate(parentUpdateSchema), async (req, res) => {
    const client = await db.connect();

    try {
        const parentId = req.params.id;
        const { name, dni, email, address, occupation, idStudent } = req.body;
        if (!(await refsBelongToSchool(db, req.auth.schoolId, { student: idStudent }))) {
            return res.status(400).json(INVALID_REFERENCE);
        }

        await client.query('BEGIN');

        // Se Obtiene el fk_people_id asociado
        const findParent = await client.query(`SELECT t.fk_people_id FROM parent t JOIN people p ON p.id = t.fk_people_id WHERE t.id = $1 AND p.fk_school_id = $2`, [parentId, req.auth.schoolId]);
        
        if (findParent.rowCount === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: "Apoderado no encontrado" });
        }
        
        const personId = findParent.rows[0].fk_people_id;
        const emailToSave = email && email.trim() !== "" ? email : null;

        // Se actualiza la tabla people
        const queryUpdatePeople = `
            UPDATE people 
            SET name = $1, dni = $2, email = $3, address = $4
            WHERE id = $5;
        `;
        await client.query(queryUpdatePeople, [name, dni, emailToSave, address, personId]);

        // Se actualiza la tabla parent
        const queryUpdateParent = `
            UPDATE parent 
            SET occupation = $1
            WHERE id = $2
            RETURNING *;
        `;
        const resultParent = await client.query(queryUpdateParent, [occupation, parentId]);

        // Se actualiza la tabla ParentStudent
        const queryUpdateParentStudent = `
            UPDATE student_parent
            SET fk_student_id = $1
            WHERE fk_parent_id = $2
        `
        if (idStudent) {
            await client.query(queryUpdateParentStudent, [ idStudent , parentId ]);
        }

        await client.query('COMMIT');
        res.status(200).json({
            message: "Apoderado actualizado correctamente",
            data: resultParent.rows[0]
        });

    } catch (error) {
        await client.query('ROLLBACK');
        console.error("❌ Error al actualizar el apoderado:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    } finally {
        client.release();
    }
});

// Eliminar Pariente
router.delete('/:id', async (req, res) => {
    try {
        const peopleId = req.params.id;

        const queryDelete = `
            DELETE FROM people 
            WHERE id = $1 AND fk_school_id = $2
            RETURNING *;
        `;
        
        const result = await db.query(queryDelete, [peopleId, req.auth.schoolId]);

        if (result.rowCount === 0) {
            return res.status(404).json({ error: "Apoderado no encontrado" });
        }

        res.status(200).json({
            message: "Apoderado eliminado con éxito",
            data: result.rows[0]
        });

    } catch (error) {
        console.error("❌ Error al eliminar el apoderado:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});


// Crear la cuenta del apoderado para que entre a ver a sus hijos: usa los datos de su ficha,
// le da el rol "Apoderado" del colegio y genera la invitación (WhatsApp o enlace).
// Exige apoderados.crear (por el método) y además usuarios.crear.
const APODERADO_TEMPLATE = ROLE_TEMPLATES.find((t) => t.name === 'Apoderado');

router.post('/:id/account', requirePermission('usuarios.crear'), validate(parentAccountSchema), async (req, res) => {
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const { rows: [ficha] } = await client.query(
            `SELECT pa.id, p.id AS person_id, p.name, p.email, p.phone, u.id AS user_id
               FROM parent pa
               JOIN people p ON p.id = pa.fk_people_id
               LEFT JOIN users u ON u.fk_people_id = p.id
              WHERE pa.id = $1 AND p.fk_school_id = $2
              FOR UPDATE OF p`,
            [req.params.id, req.auth.schoolId]
        );
        if (!ficha) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: "Apoderado no encontrado" });
        }
        if (ficha.user_id) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: "Este apoderado ya tiene cuenta. Gestiona su invitación desde Usuarios." });
        }

        const email = req.body.email ?? ficha.email?.trim().toLowerCase() ?? null;
        const phone = req.body.phone ?? ficha.phone ?? null;
        if (!email) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: "Escribe el correo del apoderado: con él iniciará sesión" });
        }
        if (req.body.channel === 'whatsapp' && !phone) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: "Para enviar la invitación por WhatsApp escribe el celular" });
        }
        await client.query(`UPDATE people SET email = $1, phone = $2 WHERE id = $3`, [email, phone, ficha.person_id]);

        // Rol "Apoderado" del colegio; si no existe, se crea desde la plantilla (sin permisos)
        let { rows: [rol] } = await client.query(
            `SELECT id FROM rol WHERE fk_school_id = $1 AND LOWER(name) = 'apoderado'`, [req.auth.schoolId]
        );
        if (!rol) {
            ({ rows: [rol] } = await client.query(
                `INSERT INTO rol (name, description, fk_school_id) VALUES ($1, $2, $3) RETURNING id`,
                [APODERADO_TEMPLATE.name, APODERADO_TEMPLATE.description, req.auth.schoolId]
            ));
        }
        if (!(await actorCanAssignRole(req.auth, rol.id, client))) {
            await client.query('ROLLBACK');
            return res.status(403).json(ESCALATION_ERROR);
        }

        // Usuario: la parte del correo antes de la @; si ya existe, con el id de la persona
        const base = email.split('@')[0].toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 30).padEnd(3, '0');
        const { rowCount: taken } = await client.query(`SELECT 1 FROM users WHERE LOWER(username) = $1`, [base]);
        const username = taken ? `${base}${ficha.person_id}` : base;

        const { rows: [user] } = await client.query(
            `INSERT INTO users (username, password_hash, state, fk_people_id, email)
             VALUES ($1, NULL, 'activo', $2, $3) RETURNING id, username, email`,
            [username, ficha.person_id, email]
        );
        await client.query(
            `INSERT INTO user_rol (fk_user_id, fk_rol_id, fk_school_id) VALUES ($1, $2, $3)`,
            [user.id, rol.id, req.auth.schoolId]
        );
        const invitation = await createInvitation(client, user.id, req.auth.userId, req.body.channel);
        await client.query('COMMIT');

        await logAuthEvent({ event: 'invitation_created', success: true, userId: user.id, schoolId: req.auth.schoolId, req,
            metadata: { created_by: req.auth.userId, channel: req.body.channel, parent_account: true } });

        res.status(201).json({
            message: "Cuenta creada. Comparte el enlace de invitación con el apoderado.",
            data: { user_id: user.id, username: user.username, email: user.email, name: ficha.name },
            invitation,
        });
    } catch (error) {
        await client.query('ROLLBACK');
        if (error.code === '23505') {
            return res.status(409).json({ error: "Ese correo ya está registrado en otra cuenta." });
        }
        console.error("❌ Error al crear la cuenta del apoderado:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    } finally {
        client.release();
    }
});

export default router;
