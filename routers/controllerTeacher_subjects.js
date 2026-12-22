import { db } from "../config/db.js";
import { Router } from "express";
import { refsBelongToSchool, INVALID_REFERENCE } from "../utils/tenant.js";
import { validate, checkIdParam } from '../middleware/validate.js';
import { teacherSubjectSchema } from '../validation/schemas.js';
import { periodFromQuery } from '../utils/periodFilter.js';

const router = Router();
router.param('id', checkIdParam);

// Un mismo docente no puede tener dos veces el mismo curso en la misma sección.
const isDuplicate = async (schoolId, { teacher_id, course_id, section_id }, exceptId = null) => {
    const { rowCount } = await db.query(
        `SELECT 1 FROM teacher_subjects
          WHERE fk_school_id = $1 AND teacher_id = $2 AND course_id = $3 AND section_id = $4
            AND ($5::int IS NULL OR id <> $5)`,
        [schoolId, teacher_id, course_id, section_id, exceptId]
    );
    return rowCount > 0;
};
const DUPLICATE = { error: "Ese docente ya tiene asignado ese curso en esa sección." };

// Obtener asignaciones (docente → curso → sección)
router.get("/", async (req, res) => {
    try {
        const { fk_school_id } = req.query;
        if (!fk_school_id) return res.status(400).json({ error: "Falta fk_school_id" });
        const period = periodFromQuery(req, res);
        if (period === undefined) return;

        const query = `
            SELECT
                ts.id AS teacher_subject_id,
                ts.fk_school_id,
                ts.teacher_id,
                p.name AS teacher_name,
                ts.course_id,
                c.name AS course_name,
                ts.section_id,
                s.name AS section_name,
                d.name AS degree_name,
                ap.name AS period_name
            FROM teacher_subjects ts
            LEFT JOIN teacher t ON ts.teacher_id = t.id
            LEFT JOIN people p ON t.fk_people_id = p.id
            LEFT JOIN courses c ON ts.course_id = c.id
            LEFT JOIN sections s ON ts.section_id = s.id
            LEFT JOIN degrees d ON s.fk_degrees = d.id
            LEFT JOIN academic_periods ap ON s.fk_academic_period_id = ap.id
            WHERE ts.fk_school_id = $1 AND ($2::int IS NULL OR s.fk_academic_period_id = $2)
            ORDER BY ts.id DESC;
        `;
        const result = await db.query(query, [fk_school_id, period]);
        res.status(200).json({ data: result.rows });
    } catch (error) {
        console.error("❌ Error al obtener asignaciones de profesores:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Crear asignación
router.post("/", validate(teacherSubjectSchema), async (req, res) => {
    try {
        const { teacher_id, course_id, section_id, fk_school_id } = req.body;

        if (!teacher_id || !course_id || !section_id || !fk_school_id) {
            return res.status(400).json({ error: "Faltan datos obligatorios (teacher_id, course_id, section_id, fk_school_id)" });
        }
        if (!(await refsBelongToSchool(db, req.auth.schoolId, { teacher: teacher_id, courses: course_id, sections: section_id }))) {
            return res.status(400).json(INVALID_REFERENCE);
        }
        if (await isDuplicate(req.auth.schoolId, req.body)) return res.status(409).json(DUPLICATE);

        const result = await db.query(
            `INSERT INTO teacher_subjects (teacher_id, course_id, section_id, fk_school_id)
             VALUES ($1, $2, $3, $4) RETURNING *;`,
            [teacher_id, course_id, section_id, fk_school_id]
        );
        res.status(201).json({ message: "Asignación creada con éxito", data: result.rows[0] });
    } catch (error) {
        if (error.code === '23503') {
            return res.status(400).json({ error: "El profesor, curso o sección proporcionado no existe." });
        }
        console.error("❌ Error al crear asignación:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Actualizar asignación
router.put("/:id", validate(teacherSubjectSchema), async (req, res) => {
    try {
        const { id } = req.params;
        const { teacher_id, course_id, section_id } = req.body;

        if (!teacher_id || !course_id || !section_id) {
            return res.status(400).json({ error: "Faltan datos para actualizar" });
        }
        if (!(await refsBelongToSchool(db, req.auth.schoolId, { teacher: teacher_id, courses: course_id, sections: section_id }))) {
            return res.status(400).json(INVALID_REFERENCE);
        }
        if (await isDuplicate(req.auth.schoolId, req.body, Number(id))) return res.status(409).json(DUPLICATE);

        const result = await db.query(
            `UPDATE teacher_subjects SET teacher_id = $1, course_id = $2, section_id = $3
             WHERE id = $4 AND fk_school_id = $5 RETURNING *;`,
            [teacher_id, course_id, section_id, id, req.auth.schoolId]
        );
        if (result.rowCount === 0) return res.status(404).json({ error: "Asignación no encontrada" });
        res.status(200).json({ message: "Asignación actualizada", data: result.rows[0] });
    } catch (error) {
        console.error("❌ Error al actualizar asignación:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Eliminar asignación
router.delete("/:id", async (req, res) => {
    try {
        const result = await db.query(
            `DELETE FROM teacher_subjects WHERE id = $1 AND fk_school_id = $2 RETURNING *;`,
            [req.params.id, req.auth.schoolId]
        );
        if (result.rowCount === 0) return res.status(404).json({ error: "Asignación no encontrada" });
        res.status(200).json({ message: "Asignación eliminada", data: result.rows[0] });
    } catch (error) {
        console.error("❌ Error al eliminar asignación:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

export default router;
