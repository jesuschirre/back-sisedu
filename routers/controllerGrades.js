import { db } from "../config/db.js";
import { Router } from "express";
import { refsBelongToSchool, INVALID_REFERENCE } from "../utils/tenant.js";
import { validate, checkIdParam } from '../middleware/validate.js';
import { gradeSchema } from '../validation/schemas.js';
import { periodFromQuery } from '../utils/periodFilter.js';

const router = Router();
router.param('id', checkIdParam);

router.get("/", async (req, res) => {
    try {
        const { fk_school_id } = req.query;
		if (!fk_school_id) return res.status(400).json({ error: "Falta fk_school_id" });
        const period = periodFromQuery(req, res);
        if (period === undefined) return;

        const result = await db.query(`SELECT 
                                    c.id,
                                    c.fk_student_id,
                                    c.fk_course_id,
                                    c.fk_periodo_evaluacion,
                                    c.fk_academic_periods,
                                    c.nota,
                                    c.tipo_evaluacion,
                                    c.fk_school_id,
                                    p.name AS student_name,
                                    p.dni AS student_dni,
                                    cu.name AS curso_name,
                                    ap.name AS periodo_evaluacion_name
                                FROM calificaciones  c
                                INNER JOIN student s
                                    ON c.fk_student_id = s.id
                                INNER JOIN people p  
					                ON s.fk_people_id = p.id
                                INNER JOIN courses cu
                                    ON c.fk_course_id = cu.id
                                INNER JOIN academic_periods ap
                                    On c.fk_academic_periods = ap.id
                                WHERE c.fk_school_id = $1 AND ($2::int IS NULL OR c.fk_academic_periods = $2)
                                ORDER BY c.id DESC;`, [fk_school_id, period]);
        res.status(200).json({ data: result.rows });
    } catch (error) {
        console.error("Error al obtener calificaciones:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});


router.post("/", validate(gradeSchema), async (req, res) => {
    try {
        const { fk_student_id, fk_course_id, fk_academic_periods, nota, tipo_evaluacion, fk_school_id } = req.body;

        if (!fk_student_id || !fk_course_id || !fk_academic_periods || nota === undefined || !tipo_evaluacion || !fk_school_id) {
            return res.status(400).json({ error: "Faltan datos obligatorios" });
        }
        if (!(await refsBelongToSchool(db, req.auth.schoolId, { student: fk_student_id, courses: fk_course_id, academic_periods: fk_academic_periods }))) {
            return res.status(400).json(INVALID_REFERENCE);
        }

        const result = await db.query(`
            INSERT INTO calificaciones
                (fk_student_id, fk_course_id, fk_academic_periods, nota, tipo_evaluacion, fk_school_id)
            VALUES ($1, $2, $3, $4, $5, $6)
            RETURNING *;
        `, [fk_student_id, fk_course_id, fk_academic_periods, nota, tipo_evaluacion, fk_school_id]);

        res.status(201).json({
            message: "Calificacion creada",
            data: result.rows[0]
        });
    } catch (error) {
        console.error("Error al crear calificacion:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

router.put("/:id", validate(gradeSchema), async (req, res) => {
    try {
        const { fk_student_id, fk_course_id, fk_academic_periods, nota, tipo_evaluacion, fk_school_id } = req.body;

        if (!fk_student_id || !fk_course_id || !fk_academic_periods || nota === undefined || !tipo_evaluacion || !fk_school_id) {
            return res.status(400).json({ error: "Faltan datos obligatorios" });
        }
        if (!(await refsBelongToSchool(db, req.auth.schoolId, { student: fk_student_id, courses: fk_course_id, academic_periods: fk_academic_periods }))) {
            return res.status(400).json(INVALID_REFERENCE);
        }

        const result = await db.query(`
            UPDATE calificaciones
            SET fk_student_id = $1, fk_course_id = $2, fk_academic_periods = $3,
                nota = $4, tipo_evaluacion = $5, fk_school_id = $6
            WHERE id = $7 AND fk_school_id = $6
            RETURNING *;
        `, [fk_student_id, fk_course_id, fk_academic_periods, nota, tipo_evaluacion, fk_school_id, req.params.id]);

        if (result.rowCount === 0) {
            return res.status(404).json({ error: "Calificacion no encontrada" });
        }

        res.status(200).json({
            message: "Calificacion actualizada",
            data: result.rows[0]
        });
    } catch (error) {
        console.error("Error al actualizar calificacion:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

router.delete("/:id", async (req, res) => {
    try {
        const result = await db.query(
            "DELETE FROM calificaciones WHERE id = $1 AND fk_school_id = $2 RETURNING *;",
            [req.params.id, req.auth.schoolId]
        );

        if (result.rowCount === 0) {
            return res.status(404).json({ error: "Calificacion no encontrada" });
        }

        res.status(200).json({
            message: "Calificacion eliminada",
            data: result.rows[0]
        });
    } catch (error) {
        console.error("Error al eliminar calificacion:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

export default router;
