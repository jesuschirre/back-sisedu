import { Router } from "express";
import { db } from "../config/db.js";

const router = Router();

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
                t5.dni AS student_dni
            FROM people AS t1
            INNER JOIN parent AS t2 ON t1.id = t2.fk_people_id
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
router.post ("/", async (req , res) => {
    const client = await db.connect();
    
    try {
        const {name, dni, email, address, fk_school_id, occupation, studentId} = req.body;

        // Validamos también que venga el studentId
        if (!name || !dni || !fk_school_id || !studentId) {
            return res.status(400).json({ error: "Faltan datos obligatorios (name, dni, fk_school_id, studentId)" });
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
router.put('/:id', async (req, res) => {
    const client = await db.connect();

    try {
        const parentId = req.params.id;
        const { name, dni, email, address, occupation, idStudent, ParentStudentId } = req.body;

        await client.query('BEGIN');

        // Se Obtiene el fk_people_id asociado
        const findParent = await client.query(`SELECT fk_people_id FROM parent WHERE id = $1`, [parentId]);
        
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
        const resulteParentStudent = await client.query(queryUpdateParentStudent, [ idStudent , ParentStudentId ])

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
            WHERE id = $1 
            RETURNING *;
        `;
        
        const result = await db.query(queryDelete, [peopleId]);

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

export default router;