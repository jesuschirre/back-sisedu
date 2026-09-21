import { db } from "../config/db.js";
import { Router } from "express";

const router = Router();

// Obtener todos los niveles por escuela
router.get("/", async (req, res) => {
    try {
        const { fk_school_id } = req.query;
        if (!fk_school_id) return res.status(400).json({ error: "Falta fk_school_id" });

        const query = `SELECT * FROM levels WHERE fk_school_id = $1 ORDER BY id DESC;`;
        const result = await db.query(query, [fk_school_id]);
        res.status(200).json({ data: result.rows });
    } catch (error) {
        console.error("❌ Error al obtener levels:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Crear nivel
router.post("/", async (req, res) => {
    try {
        const { name, fk_school_id } = req.body;
        if (!name || !fk_school_id) return res.status(400).json({ error: "Faltan datos (name, fk_school_id)" });

        const query = `
            INSERT INTO levels (name, fk_school_id) 
            VALUES ($1, $2) RETURNING *;
        `;
        const result = await db.query(query, [name, fk_school_id]);
        res.status(201).json({ message: "Nivel creado", data: result.rows[0] });
    } catch (error) {
        console.error("❌ Error al crear level:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Actualizar nivel
router.put("/:id", async (req, res) => {
    try {
        const { id } = req.params;
        const { name } = req.body;
        if (!name) return res.status(400).json({ error: "El nombre es obligatorio" });

        const query = `UPDATE levels SET name = $1 WHERE id = $2 RETURNING *;`;
        const result = await db.query(query, [name, id]);

        if (result.rowCount === 0) return res.status(404).json({ error: "Nivel no encontrado" });
        res.status(200).json({ message: "Nivel actualizado", data: result.rows[0] });
    } catch (error) {
        console.error("❌ Error al actualizar level:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Eliminar nivel
router.delete("/:id", async (req, res) => {
    try {
        const { id } = req.params;
        const query = `DELETE FROM levels WHERE id = $1 RETURNING *;`;
        const result = await db.query(query, [id]);

        if (result.rowCount === 0) return res.status(404).json({ error: "Nivel no encontrado" });
        res.status(200).json({ message: "Nivel eliminado", data: result.rows[0] });
    } catch (error) {
        console.error("❌ Error al eliminar level:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

export default router;