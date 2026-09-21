import { db } from "../config/db.js";
import { Router } from "express";

const router = Router();

// Obtener todos los grados por escuela
router.get("/", async (req, res) => {
    try {
        const { fk_school_id } = req.query;
        if (!fk_school_id) return res.status(400).json({ error: "Falta fk_school_id" });

        const query = `
            SELECT d.id, d.name, d.fk_levels, l.name AS level_name 
            FROM degrees d
            INNER JOIN levels l ON d.fk_levels = l.id
            WHERE d.fk_school_id = $1
            ORDER BY d.id DESC;
        `;
        const result = await db.query(query, [fk_school_id]);
        res.status(200).json({ data: result.rows });
    } catch (error) {
        console.error("❌ Error al obtener degrees:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Crear grado
router.post("/", async (req, res) => {
    try {
        const { name, fk_levels, fk_school_id } = req.body;
        if (!name || !fk_levels || !fk_school_id) {
            return res.status(400).json({ error: "Faltan datos (name, fk_levels, fk_school_id)" });
        }

        const query = `
            INSERT INTO degrees (name, fk_levels, fk_school_id) 
            VALUES ($1, $2, $3) RETURNING *;
        `;
        const result = await db.query(query, [name, fk_levels, fk_school_id]);
        res.status(201).json({ message: "Grado creado", data: result.rows[0] });
    } catch (error) {
        console.error("❌ Error al crear degree:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Actualizar grado
router.put("/:id", async (req, res) => {
    try {
        const { id } = req.params;
        const { name, fk_levels } = req.body;

        const query = `
            UPDATE degrees 
            SET name = $1, fk_levels = $2 
            WHERE id = $3 RETURNING *;
        `;
        const result = await db.query(query, [name, fk_levels, id]);

        if (result.rowCount === 0) return res.status(404).json({ error: "Grado no encontrado" });
        res.status(200).json({ message: "Grado actualizado", data: result.rows[0] });
    } catch (error) {
        console.error("❌ Error al actualizar degree:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Eliminar grado
router.delete("/:id", async (req, res) => {
    try {
        const { id } = req.params;
        const query = `DELETE FROM degrees WHERE id = $1 RETURNING *;`;
        const result = await db.query(query, [id]);

        if (result.rowCount === 0) return res.status(404).json({ error: "Grado no encontrado" });
        res.status(200).json({ message: "Grado eliminado", data: result.rows[0] });
    } catch (error) {
        console.error("❌ Error al eliminar degree:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

export default router;