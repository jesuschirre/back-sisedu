import { Router } from 'express';
import { db } from '../config/db.js';

const router = Router();

// Obtener todas las escuelas
router.get('/', async (req, res) => {
    try {
        const queryGetSchools = `SELECT * FROM school ORDER BY id ASC;`; 
        const result = await db.query(queryGetSchools);
        
        res.status(200).json({
            data: result.rows
        });
    } catch (error) {
        console.error("❌ Error al obtener las escuelas:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Crear una escuela
router.post('/', async (req, res) => {
    try {
        const { name, slug, email, status } = req.body;

        if (!name || !slug || !email) {
            return res.status(400).json({ error: "Faltan datos obligatorios" });
        }

        const queryCreateSchool = `
            INSERT INTO school (name, slug, contact_email, status)
            VALUES ($1, $2, $3, $4)
            RETURNING *;
        `;
        const values = [name, slug, email, status];

        const result = await db.query(queryCreateSchool, values);
        
        res.status(201).json({
            message: "Escuela creada con éxito",
            data: result.rows[0]
        });

    } catch (error) {
        console.error("❌ Error al crear la escuela:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Actualizar una escuela
router.put('/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const { name, slug, email, status } = req.body;

        const queryUpdateSchool = `
            UPDATE school 
            SET name = $1, slug = $2, contact_email = $3, status = $4
            WHERE id = $5
            RETURNING *;
        `;
        const values = [name, slug, email, status, id];

        const result = await db.query(queryUpdateSchool, values);

        if (result.rowCount === 0) {
            return res.status(404).json({ error: "Escuela no encontrada" });
        }

        res.status(200).json({
            message: "Escuela actualizada con éxito",
            data: result.rows[0]
        });

    } catch (error) {
        console.error("❌ Error al actualizar la escuela:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Eliminar una escuela
router.delete('/:id', async (req, res) => {
    try {
        const { id } = req.params;

        const queryDeleteSchool = `
            DELETE FROM school 
            WHERE id = $1 
            RETURNING *;
        `;
        const result = await db.query(queryDeleteSchool, [id]);

        if (result.rowCount === 0) {
            return res.status(404).json({ error: "Escuela no encontrada" });
        }

        res.status(200).json({
            message: "Escuela eliminada con éxito",
            data: result.rows[0]
        });

    } catch (error) {
        console.error("❌ Error al eliminar la escuela:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

export default router;