import { db } from "../config/db.js";
import { Router } from "express";
import { validate, checkIdParam } from '../middleware/validate.js';
import { teacherSchema } from '../validation/schemas.js';

const router = Router();
router.param('id', checkIdParam);


// Obtener todos los Profesores por Escuela
router.get("/", async (req, res) => {
    try {
        const { fk_school_id } = req.query;

        if (!fk_school_id) {
            return res.status(400).json({ error: "Falta el parámetro fk_school_id en la URL" });
        }
        
        const queryteacher = `
            SELECT
                t1.id AS person_id, t1.name, t1.dni, t1.email, t1.address,
                t2.id AS teacher_id, t2.hiring_date, t2.specialty, t2.state
            FROM people AS t1
            INNER JOIN teacher AS t2
                ON t1.id = t2.fk_people_id
            WHERE t1.fk_school_id = $1
            ORDER BY teacher_id DESC
        `;
        
        const result = await db.query(queryteacher, [fk_school_id]);
        
        res.status(200).json({
            data: result.rows 
        });
    } catch (error) {
        console.error("❌ Error al obtener los profesores: ", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Crear Persona y Profesor
router.post("/", validate(teacherSchema), async (req, res) => {
    const client = await db.connect();

    try {
        const { name, dni, email, address, fk_school_id, hiring_date, specialty, state } = req.body;

        if (!name || !dni || !fk_school_id || !specialty) {
            return res.status(400).json({ error: "Faltan datos obligatorios (name, dni, fk_school_id, specialty)" });
        }

        await client.query("BEGIN"); 
        const emailToSave = email && email.trim() !== "" ? email : null;

        const queryPeople = `
            INSERT INTO people (name, dni, email, address, fk_school_id)
            VALUES ($1, $2, $3, $4, $5)
            RETURNING id;
        `;
        const resPeople = await client.query(queryPeople, [name, dni, emailToSave, address, fk_school_id]);
        const newPersonId = resPeople.rows[0].id;

        const today = new Date().toISOString().split('T')[0];
        const finalHiringDate = hiring_date || today;

        const queryTeacher = `
            INSERT INTO teacher (hiring_date, specialty, state, fk_people_id)
            VALUES ($1, $2, $3, $4)
            RETURNING *;
        `;
        const resTeacher = await client.query(queryTeacher, [finalHiringDate, specialty, state, newPersonId]);

        await client.query("COMMIT"); 

        res.status(201).json({
            message: "Profesor creado con éxito",
            data: {
                person_id: newPersonId,
                ...resTeacher.rows[0]
            }
        });
    } catch (error) {
        await client.query("ROLLBACK");
        console.error("❌ Error al crear el profesor:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    } finally {
        client.release();
    }
});

// Actualizar Persona y Profesor
router.put("/:id", validate(teacherSchema), async (req, res) => {
    const client = await db.connect();

    try {
        const teacherId = req.params.id;
        const { name, dni, email, address, hiring_date, specialty, state } = req.body;

        await client.query("BEGIN");

        const findTeacher = await client.query(`SELECT t.fk_people_id FROM teacher t JOIN people p ON p.id = t.fk_people_id WHERE t.id = $1 AND p.fk_school_id = $2`, [teacherId, req.auth.schoolId]);
        
        if (findTeacher.rowCount === 0) {
            await client.query("ROLLBACK");
            return res.status(404).json({ error: "Profesor no encontrado" });
        }
        
        const personId = findTeacher.rows[0].fk_people_id;
        const emailToSave = email && email.trim() !== "" ? email : null;

        const queryUpdatePeople = `
            UPDATE people 
            SET name = $1, dni = $2, email = $3, address = $4
            WHERE id = $5;
        `;
        await client.query(queryUpdatePeople, [name, dni, emailToSave, address, personId]);

        const queryUpdateTeacher = `
            UPDATE teacher 
            SET hiring_date = $1, specialty = $2, state = $3
            WHERE id = $4
            RETURNING *;
        `;
        const resultTeacher = await client.query(queryUpdateTeacher, [hiring_date, specialty, state, teacherId]);

        await client.query("COMMIT");

        res.status(200).json({
            message: "Profesor actualizado correctamente",
            data: resultTeacher.rows[0]
        });

    } catch (error) {
        await client.query("ROLLBACK");
        console.error("❌ Error al actualizar el profesor:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    } finally {
        client.release();
    }
});

// Eliminar Profesor
router.delete("/:id", async (req, res) => {
    try {
        const peopleId = req.params.id;
        
        const queryDelete = `
            DELETE FROM people
            WHERE id = $1 AND fk_school_id = $2
            RETURNING *;
        `;
        
        const result = await db.query(queryDelete, [peopleId, req.auth.schoolId]);

        if (result.rowCount === 0) {
            return res.status(404).json({ error: "Profesor no encontrado" });
        }

        res.status(200).json({
            message: "Profesor eliminado con éxito",
            data: result.rows[0]
        });

    } catch (error) {
        console.error("❌ Error al eliminar el profesor:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

export default router;