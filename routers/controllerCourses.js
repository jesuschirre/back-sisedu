import { db } from "../config/db.js";
import { Router } from "express";
import { validate, checkIdParam } from '../middleware/validate.js';
import { courseSchema } from '../validation/schemas.js';

const router = Router();
router.param('id', checkIdParam);

// Obtener todos los cursos por escuela
router.get("/", async (req, res) => {
    try {
        const { fk_school_id } = req.query;
        if (!fk_school_id) return res.status(400).json({ error: "Falta fk_school_id" });

        const query = `SELECT * FROM courses WHERE fk_school_id = $1 ORDER BY id DESC;`;
        const result = await db.query(query, [fk_school_id]);
        res.status(200).json({ data: result.rows });
    } catch (error) {
        console.error("❌ Error al obtener cursos:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Crear curso
router.post("/", validate(courseSchema), async (req, res) => {
    try {
        const { name, description, fk_school_id } = req.body;
        if (!name || !fk_school_id) return res.status(400).json({ error: "Faltan datos (name, fk_school_id)" });

        const query = `
            INSERT INTO courses (name, description, fk_school_id) 
            VALUES ($1, $2, $3) RETURNING *;
        `;
        const result = await db.query(query, [name, description, fk_school_id]);
        res.status(201).json({ message: "Curso creado", data: result.rows[0] });
    } catch (error) {
        console.error("❌ Error al crear curso:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Actualizar curso
router.put("/:id", validate(courseSchema), async (req, res) => {
    try {
        const { id } = req.params;
        const { name, description } = req.body;
        if (!name) return res.status(400).json({ error: "El nombre es obligatorio" });

        const query = `UPDATE courses SET name = $1, description = $2 WHERE id = $3 AND fk_school_id = $4 RETURNING *;`;
        const result = await db.query(query, [name, description, id, req.auth.schoolId]);

        if (result.rowCount === 0) return res.status(404).json({ error: "Curso no encontrado" });
        res.status(200).json({ message: "Curso actualizado", data: result.rows[0] });
    } catch (error) {
        console.error("❌ Error al actualizar curso:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Eliminar curso
router.delete("/:id", async (req, res) => {
    try {
        const { id } = req.params;
        const query = `DELETE FROM courses WHERE id = $1 AND fk_school_id = $2 RETURNING *;`;
        const result = await db.query(query, [id, req.auth.schoolId]);

        if (result.rowCount === 0) return res.status(404).json({ error: "Curso no encontrado" });
        res.status(200).json({ message: "Curso eliminado", data: result.rows[0] });
    } catch (error) {
        console.error("❌ Error al eliminar curso:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

export default router;