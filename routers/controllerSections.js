import { db } from "../config/db.js";
import { Router } from "express";

const router = Router();

// Obtener secciones con nombres de grado, periodo y tutor
router.get("/", async (req, res) => {
    try {
        const { fk_school_id } = req.query;
        if (!fk_school_id) return res.status(400).json({ error: "Falta fk_school_id" });

        const query = `
            SELECT 
                s.id, s.name, s.capacity, s.fk_school_id,
                s.fk_degrees, d.name AS degree_name,
                s.fk_academic_period_id, ap.name AS period_name,
                s.fk_tutor_id, p.name AS tutor_name,
                d.id AS id_degrees,ap.id AS id_acade_perids, 
                t.id AS id_teacher
            FROM sections s
            LEFT JOIN degrees d ON s.fk_degrees = d.id
            LEFT JOIN academic_periods ap ON s.fk_academic_period_id = ap.id
            LEFT JOIN teacher t ON s.fk_tutor_id = t.id
            LEFT JOIN people p ON t.fk_people_id = p.id
            WHERE s.fk_school_id = $1
            ORDER BY s.id DESC;
        `;
        const result = await db.query(query, [fk_school_id]);
        res.status(200).json({ data: result.rows });
    } catch (error) {
        console.error("❌ Error al obtener secciones:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Crear sección
router.post("/", async (req, res) => {
    try {
        const { name, fk_degrees, fk_academic_period_id, capacity, fk_tutor_id, fk_school_id } = req.body;
        
        if (!name || !fk_degrees || !fk_academic_period_id || !fk_school_id) {
            return res.status(400).json({ error: "Faltan datos obligatorios" });
        }

        const query = `
            INSERT INTO sections (name, fk_degrees, fk_academic_period_id, capacity, fk_tutor_id, fk_school_id) 
            VALUES ($1, $2, $3, $4, $5, $6) RETURNING *;
        `;
        const result = await db.query(query, [name, fk_degrees, fk_academic_period_id, capacity, fk_tutor_id, fk_school_id]);
        res.status(201).json({ message: "Sección creada", data: result.rows[0] });
    } catch (error) {
        console.error("❌ Error al crear sección:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Actualizar sección
router.put("/:id", async (req, res) => {
    try {
        const { id } = req.params;
        const { name, fk_degrees, fk_academic_period_id, capacity, fk_tutor_id } = req.body;

        if (!name) return res.status(400).json({ error: "El nombre es obligatorio" });

        const query = `
            UPDATE sections 
            SET name = $1, fk_degrees = $2, fk_academic_period_id = $3, capacity = $4, fk_tutor_id = $5 
            WHERE id = $6 RETURNING *;
        `;
        const result = await db.query(query, [name, fk_degrees, fk_academic_period_id, capacity, fk_tutor_id, id]);

        if (result.rowCount === 0) return res.status(404).json({ error: "Sección no encontrada" });
        res.status(200).json({ message: "Sección actualizada", data: result.rows[0] });
    } catch (error) {
        console.error("❌ Error al actualizar sección:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Eliminar sección
router.delete("/:id", async (req, res) => {
    try {
        const { id } = req.params;
        const query = `DELETE FROM sections WHERE id = $1 RETURNING *;`;
        const result = await db.query(query, [id]);

        if (result.rowCount === 0) return res.status(404).json({ error: "Sección no encontrada" });
        res.status(200).json({ message: "Sección eliminada", data: result.rows[0] });
    } catch (error) {
        console.error("❌ Error al eliminar sección:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

export default router;