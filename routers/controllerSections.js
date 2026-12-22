import { db } from "../config/db.js";
import { Router } from "express";
import { refsBelongToSchool, INVALID_REFERENCE } from "../utils/tenant.js";
import { validate, checkIdParam } from '../middleware/validate.js';
import { sectionCreateSchema, sectionUpdateSchema } from '../validation/schemas.js';
import { periodFromQuery } from '../utils/periodFilter.js';

const router = Router();
router.param('id', checkIdParam);

// Obtener secciones con nombres de grado, periodo y tutor
router.get("/", async (req, res) => {
    try {
        const { fk_school_id } = req.query;
        if (!fk_school_id) return res.status(400).json({ error: "Falta fk_school_id" });
        const period = periodFromQuery(req, res);
        if (period === undefined) return;

        const query = `
            SELECT 
                s.id, s.name, s.capacity, s.fk_school_id,
                s.fk_degrees, d.name AS degree_name,
                s.fk_academic_period_id, ap.name AS period_name,
                s.fk_tutor_id, p.name AS tutor_name,
                d.id AS id_degrees,ap.id AS id_acade_perids, 
                t.id AS id_teacher,
                l.name AS level_name, ap.year AS period_year,
                (SELECT COUNT(*)::int FROM enrollment e
                   WHERE e.fk_section_id = s.id AND LOWER(e.status) = 'activo') AS enrolled
            FROM sections s
            LEFT JOIN degrees d ON s.fk_degrees = d.id
            LEFT JOIN levels l ON d.fk_levels = l.id
            LEFT JOIN academic_periods ap ON s.fk_academic_period_id = ap.id
            LEFT JOIN teacher t ON s.fk_tutor_id = t.id
            LEFT JOIN people p ON t.fk_people_id = p.id
            WHERE s.fk_school_id = $1 AND ($2::int IS NULL OR s.fk_academic_period_id = $2)
            ORDER BY s.id DESC;
        `;
        const result = await db.query(query, [fk_school_id, period]);
        res.status(200).json({ data: result.rows });
    } catch (error) {
        console.error("❌ Error al obtener secciones:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Crear sección
router.post("/", validate(sectionCreateSchema), async (req, res) => {
    try {
        const { name, fk_degrees, fk_academic_period_id, capacity, fk_tutor_id, fk_school_id } = req.body;
        
        if (!name || !fk_degrees || !fk_academic_period_id || !fk_school_id) {
            return res.status(400).json({ error: "Faltan datos obligatorios" });
        }
        if (!(await refsBelongToSchool(db, req.auth.schoolId, { degrees: fk_degrees, academic_periods: fk_academic_period_id, teacher: fk_tutor_id }))) {
            return res.status(400).json(INVALID_REFERENCE);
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
router.put("/:id", validate(sectionUpdateSchema), async (req, res) => {
    try {
        const { id } = req.params;
        const { name, fk_degrees, fk_academic_period_id, capacity, fk_tutor_id } = req.body;

        if (!name) return res.status(400).json({ error: "El nombre es obligatorio" });
        if (!(await refsBelongToSchool(db, req.auth.schoolId, { degrees: fk_degrees, academic_periods: fk_academic_period_id, teacher: fk_tutor_id }))) {
            return res.status(400).json(INVALID_REFERENCE);
        }

        const query = `
            UPDATE sections 
            SET name = $1, fk_degrees = $2, fk_academic_period_id = $3, capacity = $4, fk_tutor_id = $5 
            WHERE id = $6 AND fk_school_id = $7 RETURNING *;
        `;
        const result = await db.query(query, [name, fk_degrees, fk_academic_period_id, capacity, fk_tutor_id, id, req.auth.schoolId]);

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
        const query = `DELETE FROM sections WHERE id = $1 AND fk_school_id = $2 RETURNING *;`;
        const result = await db.query(query, [id, req.auth.schoolId]);

        if (result.rowCount === 0) return res.status(404).json({ error: "Sección no encontrada" });
        res.status(200).json({ message: "Sección eliminada", data: result.rows[0] });
    } catch (error) {
        if (error.code === '23503') {
            return res.status(409).json({ error: "No se puede eliminar: la sección tiene docentes asignados. Quita primero sus asignaciones." });
        }
        console.error("❌ Error al eliminar sección:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

export default router;