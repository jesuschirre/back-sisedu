import { Router } from "express";
import { db } from '../config/db.js';
import { validate, checkIdParam } from '../middleware/validate.js';
import { studentSchema } from '../validation/schemas.js';

const router = Router();
router.param('id', checkIdParam);
// obtener todos los Estudiantes por School
router.get("/", async (req, res) => {
    try {
        const { idSchool } = req.query;

        if ( !idSchool ) {
            return res.status(400).json({ error: "Falta el parámetro idSchool en la URL" });
        }

        const queryStudent = `
            SELECT
                t1.id AS person_id, t1.name, t1.dni, t1.email, t1.address,
                t2.id AS student_id, t2.start_date, t2.state
            FROM people AS t1
            INNER JOIN student AS t2
                ON t1.id = t2.fk_people_id
            WHERE t1.fk_school_id = $1
            ORDER BY student_id DESC
        `
        const result = await db.query( queryStudent, [idSchool] )
        res.status(200).json({
            data: result.rows 
        })
    } catch (error) {
        console.error("❌ Error al obtener los estudiantes: ", error)
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Crear Persona y Estudiante
router.post('/', validate(studentSchema), async (req, res) => {
    const client = await db.connect(); 

    try {
        // Extraer los datos
        const { name, dni, email, address, start_date, state, fk_school_id } = req.body;

        if (!name || !dni || !fk_school_id) {
            return res.status(400).json({ error: "Faltan datos obligatorios (dni, name, fk_school_id)" });
        }

        await client.query('BEGIN');
        const emailToSave = email && email.trim() !== "" ? email : null;
        // Se inserta en la tabla people
        const queryPeople = `
            INSERT INTO people (name, dni, email, address, fk_school_id)
            VALUES ($1, $2, $3, $4, $5)
            RETURNING id;
        `;
        const resPeople = await client.query(queryPeople, [name, dni, emailToSave, address, fk_school_id]);
        // Extraemos el id de la tabla people
        const newPersonId = resPeople.rows[0].id;

        const today = new Date().toISOString().split('T')[0];
        const finalStartDate = start_date || today;

        // Se inserta en la tabla student
        const queryStudent = `
            INSERT INTO student (start_date, state, fk_people_id)
            VALUES ($1, $2, $3)
            RETURNING *;
        `;
        const resStudent = await client.query(queryStudent, [finalStartDate, state, newPersonId]);

        await client.query('COMMIT');

        res.status(201).json({
            message: "Estudiante creado con éxito",
            data: {
                person_id: newPersonId,
                ...resStudent.rows[0]
            }
        });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error("❌ Error al crear el estudiante:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    } finally {
        client.release();
    }
});

// Actualizar Persona y Estudiante
router.put('/:id', validate(studentSchema), async (req, res) => {
    const client = await db.connect();

    try {
        const studentId = req.params.id;
        const { name, dni, email, address, start_date, state } = req.body;

        await client.query('BEGIN');

        // Se Traea a el estudiante
        const findStudent = await client.query(`SELECT t.fk_people_id FROM student t JOIN people p ON p.id = t.fk_people_id WHERE t.id = $1 AND p.fk_school_id = $2`, [studentId, req.auth.schoolId]);
        
        // Verificamos si el estudiante se encontro
        if (findStudent.rowCount === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: "Estudiante no encontrado" });
        }
        
        const personId = findStudent.rows[0].fk_people_id;
        const emailToSave = email && email.trim() !== "" ? email : null;
        // Se actualiza la información personal
        const queryUpdatePeople = `
            UPDATE people 
            SET name = $1, dni = $2, email = $3, address = $4
            WHERE id = $5;
        `;
        await client.query(queryUpdatePeople, [name, dni, emailToSave, address, personId]);

        // Actualizamos la información académica (student)
        const queryUpdateStudent = `
            UPDATE student 
            SET start_date = $1, state = $2
            WHERE id = $3
            RETURNING *;
        `;
        const resultStudent = await client.query(queryUpdateStudent, [start_date, state, studentId]);

        await client.query('COMMIT');

        res.status(200).json({
            message: "Estudiante actualizado correctamente",
            data: resultStudent.rows[0]
        });

    } catch (error) {
        await client.query('ROLLBACK');
        console.error("❌ Error al actualizar el estudiante:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    } finally {
        client.release();
    }
});


// Eliminar Estudiante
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
            return res.status(404).json({ error: "Estudiante no encontrado" });
        }

        res.status(200).json({
            message: "Estudiante eliminado con éxito",
            data: result.rows[0]
        });

    } catch (error) {
        console.error("❌ Error al eliminar el estudiante:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

export default router;