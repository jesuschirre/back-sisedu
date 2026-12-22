import { db } from "../config/db.js";
import { Router } from "express";
import { validate, checkIdParam } from '../middleware/validate.js';
import { academicPeriodCreateSchema, academicPeriodUpdateSchema } from '../validation/schemas.js';

const router = Router();
router.param('id', checkIdParam);

// Obtener periodos académicos
router.get("/", async (req, res) => {
    try {
        const { fk_school_id } = req.query;
        if (!fk_school_id) return res.status(400).json({ error: "Falta fk_school_id" });

        const query = `SELECT * FROM academic_periods WHERE fk_school_id = $1 ORDER BY year DESC, id DESC;`;
        const result = await db.query(query, [fk_school_id]);
        res.status(200).json({ data: result.rows });
    } catch (error) {
        console.error("❌ Error al obtener periodos:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Crear periodo
router.post("/", validate(academicPeriodCreateSchema), async (req, res) => {
    try {
        const { name, start_date, end_date, status, year, fk_school_id } = req.body;
        if (!name || !year || !fk_school_id) {
            return res.status(400).json({ error: "Faltan datos (name, year, fk_school_id)" });
        }

        const query = `
            INSERT INTO academic_periods (name, start_date, end_date, status, year, fk_school_id) 
            VALUES ($1, $2, $3, $4, $5, $6) RETURNING *;
        `;
        const result = await db.query(query, [name, start_date, end_date, status, year, fk_school_id]);
        res.status(201).json({ message: "Periodo creado", data: result.rows[0] });
    } catch (error) {
        console.error("❌ Error al crear periodo:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Actualizar periodo
router.put("/:id", validate(academicPeriodUpdateSchema), async (req, res) => {
    try {
        const { id } = req.params;
        const { name, start_date, end_date, status, year } = req.body;

        const query = `
            UPDATE academic_periods 
            SET name = $1, start_date = $2, end_date = $3, status = $4, year = $5 
            WHERE id = $6 AND fk_school_id = $7 RETURNING *;
        `;
        const result = await db.query(query, [name, start_date, end_date, status, year, id, req.auth.schoolId]);

        if (result.rowCount === 0) return res.status(404).json({ error: "Periodo no encontrado" });
        res.status(200).json({ message: "Periodo actualizado", data: result.rows[0] });
    } catch (error) {
        console.error("❌ Error al actualizar periodo:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Eliminar periodo
router.delete("/:id", async (req, res) => {
    try {
        const { id } = req.params;
        const query = `DELETE FROM academic_periods WHERE id = $1 AND fk_school_id = $2 RETURNING *;`;
        const result = await db.query(query, [id, req.auth.schoolId]);

        if (result.rowCount === 0) return res.status(404).json({ error: "Periodo no encontrado" });
        res.status(200).json({ message: "Periodo eliminado", data: result.rows[0] });
    } catch (error) {
        console.error("❌ Error al eliminar periodo:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

export default router;