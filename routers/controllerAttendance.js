import { db } from "../config/db.js";
import { Router } from "express";
import { refsBelongToSchool, INVALID_REFERENCE } from "../utils/tenant.js";
import { validate, checkIdParam } from '../middleware/validate.js';
import { attendanceSchema } from '../validation/schemas.js';
import { periodFromQuery } from '../utils/periodFilter.js';

const router = Router();
router.param('id', checkIdParam);

router.get("/", async (req, res) => {
    try {
        const { fk_school_id } = req.query;
		if (!fk_school_id) return res.status(400).json({ error: "Falta fk_school_id" });
        const period = periodFromQuery(req, res);
        if (period === undefined) return;
        // La asistencia no guarda el año: se filtra por las fechas del año académico (o su año calendario)
        const result = await db.query(
                   `SELECT
                    a.id,
                    a.fk_student_id,
                    a.date,
                    a.status,
                    a.fk_school_id,
                    p.name AS student_name,
                    p.dni AS student_dni
                    FROM asistencias a
                    INNER JOIN student s
                        ON a.fk_student_id = s.id
                    INNER JOIN people p  
					    ON s.fk_people_id = p.id
                    WHERE a.fk_school_id = $1 AND ($2::int IS NULL OR EXISTS (
                        SELECT 1 FROM academic_periods ap
                         WHERE ap.id = $2 AND ap.fk_school_id = $1
                           AND a.date >= COALESCE(ap.start_date, make_date(ap.year, 1, 1))
                           AND a.date <= COALESCE(ap.end_date, make_date(ap.year, 12, 31))))
                    ORDER BY a.id DESC`,[fk_school_id, period]);
        res.status(200).json({ data: result.rows });
    } catch (error) {
        console.error("Error al obtener asistencias:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

router.post("/", validate(attendanceSchema), async (req, res) => {
    try {
        const { fk_student_id, date, status, fk_school_id } = req.body;

        if (!fk_student_id || !date || !status || !fk_school_id) {
            return res.status(400).json({ error: "Faltan datos obligatorios" });
        }
        if (!(await refsBelongToSchool(db, req.auth.schoolId, { student: fk_student_id }))) {
            return res.status(400).json(INVALID_REFERENCE);
        }

        const result = await db.query(`
            INSERT INTO asistencias (fk_student_id, date, status, fk_school_id)
            VALUES ($1, $2, $3, $4)
            RETURNING *;
        `, [fk_student_id, date, status, fk_school_id]);

        res.status(201).json({
            message: "Asistencia creada",
            data: result.rows[0]
        });
    } catch (error) {
        console.error("Error al crear asistencia:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

router.put("/:id", validate(attendanceSchema), async (req, res) => {
    try {
        const { fk_student_id, date, status, fk_school_id } = req.body;

        if (!fk_student_id || !date || !status || !fk_school_id) {
            return res.status(400).json({ error: "Faltan datos obligatorios" });
        }
        if (!(await refsBelongToSchool(db, req.auth.schoolId, { student: fk_student_id }))) {
            return res.status(400).json(INVALID_REFERENCE);
        }

        const result = await db.query(`
            UPDATE asistencias
            SET fk_student_id = $1, date = $2, status = $3, fk_school_id = $4
            WHERE id = $5 AND fk_school_id = $4
            RETURNING *;
        `, [fk_student_id, date, status, fk_school_id, req.params.id]);

        if (result.rowCount === 0) {
            return res.status(404).json({ error: "Asistencia no encontrada" });
        }

        res.status(200).json({
            message: "Asistencia actualizada",
            data: result.rows[0]
        });
    } catch (error) {
        console.error("Error al actualizar asistencia:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

router.delete("/:id", async (req, res) => {
    try {
        const result = await db.query(
            "DELETE FROM asistencias WHERE id = $1 AND fk_school_id = $2 RETURNING *;",
            [req.params.id, req.auth.schoolId]
        );

        if (result.rowCount === 0) {
            return res.status(404).json({ error: "Asistencia no encontrada" });
        }

        res.status(200).json({
            message: "Asistencia eliminada",
            data: result.rows[0]
        });
    } catch (error) {
        console.error("Error al eliminar asistencia:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

export default router;
