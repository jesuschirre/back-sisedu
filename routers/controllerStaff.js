import { Router } from "express";
import { db } from "../config/db.js";
import { validate, checkIdParam } from '../middleware/validate.js';
import { staffSchema } from '../validation/schemas.js';

const router = Router();
router.param('id', checkIdParam);

// Obtener todo el personal por Escuela
router.get("/", async (req, res) => {
    try {
        const { fk_school_id } = req.query;

        if (!fk_school_id) {
            return res.status(400).json({ error: "Falta el parámetro fk_school_id en la URL" });
        }
        
        const queryStaff = `
            SELECT
                t1.id AS person_id, t1.name, t1.dni, t1.email, t1.address,
                t2.id AS staff_id, t2.position
            FROM people AS t1
            INNER JOIN staff AS t2
                ON t1.id = t2.fk_people_id
            WHERE t1.fk_school_id = $1
            ORDER BY staff_id DESC
        `;
        
        const result = await db.query(queryStaff, [fk_school_id]);
        
        res.status(200).json({
            data: result.rows 
        });
    } catch (error) {
        console.error("❌ Error al obtener el personal: ", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Crear Persona y Personal (Staff)
router.post("/", validate(staffSchema), async (req, res) => {
    const client = await db.connect();

    try {
        const { name, dni, email, address, fk_school_id, position } = req.body;

        if (!name || !dni || !fk_school_id || !position) {
            return res.status(400).json({ error: "Faltan datos obligatorios (name, dni, fk_school_id, position)" });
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

        const queryStaff = `
            INSERT INTO staff (position, fk_people_id)
            VALUES ($1, $2)
            RETURNING *;
        `;
        const resStaff = await client.query(queryStaff, [position, newPersonId]);

        await client.query("COMMIT"); 

        res.status(201).json({
            message: "Personal creado con éxito",
            data: {
                person_id: newPersonId,
                ...resStaff.rows[0]
            }
        });
    } catch (error) {
        await client.query("ROLLBACK");
        console.error("❌ Error al crear el personal:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    } finally {
        client.release();
    }
});

// Actualizar Persona y Personal
router.put("/:id", validate(staffSchema), async (req, res) => {
    const client = await db.connect();

    try {
        const staffId = req.params.id;
        const { name, dni, email, address, position } = req.body;

        await client.query("BEGIN");

        const findStaff = await client.query(`SELECT t.fk_people_id FROM staff t JOIN people p ON p.id = t.fk_people_id WHERE t.id = $1 AND p.fk_school_id = $2`, [staffId, req.auth.schoolId]);
        
        if (findStaff.rowCount === 0) {
            await client.query("ROLLBACK");
            return res.status(404).json({ error: "Personal no encontrado" });
        }
        
        const personId = findStaff.rows[0].fk_people_id;
        const emailToSave = email && email.trim() !== "" ? email : null;
        const queryUpdatePeople = `
            UPDATE people 
            SET name = $1, dni = $2, email = $3, address = $4
            WHERE id = $5;
        `;
        await client.query(queryUpdatePeople, [name, dni, emailToSave, address, personId]);

        const queryUpdateStaff = `
            UPDATE staff 
            SET position = $1
            WHERE id = $2
            RETURNING *;
        `;
        const resultStaff = await client.query(queryUpdateStaff, [position, staffId]);

        await client.query("COMMIT");

        res.status(200).json({
            message: "Personal actualizado correctamente",
            data: resultStaff.rows[0]
        });

    } catch (error) {
        await client.query("ROLLBACK");
        console.error("❌ Error al actualizar el personal:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    } finally {
        client.release();
    }
});

// Eliminar Personal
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
            return res.status(404).json({ error: "Personal no encontrado" });
        }

        res.status(200).json({
            message: "Personal eliminado con éxito",
            data: result.rows[0]
        });

    } catch (error) {
        console.error("❌ Error al eliminar el personal:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

export default router;