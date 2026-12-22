import { db } from "../config/db.js";
import { Router } from "express";
import { refsBelongToSchool, INVALID_REFERENCE } from "../utils/tenant.js";
import { validate, checkIdParam } from '../middleware/validate.js';
import { evaluationPeriodSchema } from '../validation/schemas.js';

const router = Router();
router.param('id', checkIdParam);

router.get("/", async (req, res) => {
    try {
        const result = await db.query(
            "SELECT * FROM periodos_evaluacion WHERE fk_school_id = $1 ORDER BY id DESC;",
            [req.auth.schoolId]
        );
        res.status(200).json({ data: result.rows });
    } catch (error) {
        console.error("Error al obtener periodos de evaluacion:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

router.get("/:id", async (req, res) => {
    try {
        const result = await db.query(
            "SELECT * FROM periodos_evaluacion WHERE id = $1 AND fk_school_id = $2;",
            [req.params.id, req.auth.schoolId]
        );

        if (result.rowCount === 0) {
            return res.status(404).json({ error: "Periodo de evaluacion no encontrado" });
        }

        res.status(200).json({ data: result.rows[0] });
    } catch (error) {
        console.error("Error al obtener periodo de evaluacion:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

router.post("/", validate(evaluationPeriodSchema), async (req, res) => {
    try {
        const { tipo, start_date, end_date, fk_academic_period_id, fk_school_id } = req.body;

        if (!tipo || !start_date || !end_date || !fk_academic_period_id || !fk_school_id) {
            return res.status(400).json({ error: "Faltan datos obligatorios" });
        }
        if (!(await refsBelongToSchool(db, req.auth.schoolId, { academic_periods: fk_academic_period_id }))) {
            return res.status(400).json(INVALID_REFERENCE);
        }

        const result = await db.query(`
            INSERT INTO periodos_evaluacion
                (tipo, start_date, end_date, fk_academic_period_id, fk_school_id)
            VALUES ($1, $2, $3, $4, $5)
            RETURNING *;
        `, [tipo, start_date, end_date, fk_academic_period_id, fk_school_id]);

        res.status(201).json({
            message: "Periodo de evaluacion creado",
            data: result.rows[0]
        });
    } catch (error) {
        console.error("Error al crear periodo de evaluacion:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

router.put("/:id", validate(evaluationPeriodSchema), async (req, res) => {
    try {
        const { tipo, start_date, end_date, fk_academic_period_id, fk_school_id } = req.body;

        if (!tipo || !start_date || !end_date || !fk_academic_period_id || !fk_school_id) {
            return res.status(400).json({ error: "Faltan datos obligatorios" });
        }
        if (!(await refsBelongToSchool(db, req.auth.schoolId, { academic_periods: fk_academic_period_id }))) {
            return res.status(400).json(INVALID_REFERENCE);
        }

        const result = await db.query(`
            UPDATE periodos_evaluacion
            SET tipo = $1, start_date = $2, end_date = $3,
                fk_academic_period_id = $4, fk_school_id = $5
            WHERE id = $6 AND fk_school_id = $5
            RETURNING *;
        `, [tipo, start_date, end_date, fk_academic_period_id, fk_school_id, req.params.id]);

        if (result.rowCount === 0) {
            return res.status(404).json({ error: "Periodo de evaluacion no encontrado" });
        }

        res.status(200).json({
            message: "Periodo de evaluacion actualizado",
            data: result.rows[0]
        });
    } catch (error) {
        console.error("Error al actualizar periodo de evaluacion:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

router.delete("/:id", async (req, res) => {
    try {
        const result = await db.query(
            "DELETE FROM periodos_evaluacion WHERE id = $1 AND fk_school_id = $2 RETURNING *;",
            [req.params.id, req.auth.schoolId]
        );

        if (result.rowCount === 0) {
            return res.status(404).json({ error: "Periodo de evaluacion no encontrado" });
        }

        res.status(200).json({
            message: "Periodo de evaluacion eliminado",
            data: result.rows[0]
        });
    } catch (error) {
        console.error("Error al eliminar periodo de evaluacion:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

export default router;
