import { db } from "../config/db.js";
import { Router } from "express";

const router = Router();

// Obtener asignaciones
router.get("/", async (req, res) => {
    try {
        const { fk_school_id } = req.query;
        if (!fk_school_id) return res.status(400).json({ error: "Falta fk_school_id" });

        const query = `
            SELECT 
                ts.id AS teacher_subject_id,
                ts.fk_school_id,
                
                ts.teacher_id, 
                p.name AS teacher_name,
                
                ts.course_id, 
                c.name AS course_name,
                
                ts.section_id, 
                s.name AS section_name

            FROM teacher_subjects ts
            -- Salto doble para llegar al nombre del profesor
            LEFT JOIN teacher t ON ts.teacher_id = t.id
            LEFT JOIN people p ON t.fk_people_id = p.id
            
            -- Joins directos para curso y sección
            LEFT JOIN courses c ON ts.course_id = c.id
            LEFT JOIN sections s ON ts.section_id = s.id
            
            WHERE ts.fk_school_id = $1
            ORDER BY ts.id DESC;
        `;
        
        const result = await db.query(query, [fk_school_id]);
        res.status(200).json({ data: result.rows });
        
    } catch (error) {
        console.error("❌ Error al obtener asignaciones de profesores:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Crear asignación (Profesor -> Curso -> Sección)
router.post("/", async (req, res) => {
    try {
        const { teacher_id, course_id, section_id, fk_school_id } = req.body;
        
        if (!teacher_id || !course_id || !section_id || !fk_school_id) {
            return res.status(400).json({ error: "Faltan datos obligatorios (teacher_id, course_id, section_id, fk_school_id)" });
        }

        const query = `
            INSERT INTO teacher_subjects (teacher_id, course_id, section_id, fk_school_id) 
            VALUES ($1, $2, $3, $4) 
            RETURNING *;
        `;
        const result = await db.query(query, [teacher_id, course_id, section_id, fk_school_id]);
        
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
router.put("/:id", async (req, res) => {
    try {
        const { id } = req.params;
        const { teacher_id, course_id, section_id } = req.body;

        if (!teacher_id || !course_id || !section_id) {
            return res.status(400).json({ error: "Faltan datos para actualizar" });
        }

        const query = `
            UPDATE teacher_subjects 
            SET teacher_id = $1, course_id = $2, section_id = $3
            WHERE id = $4 
            RETURNING *;
        `;
        const result = await db.query(query, [teacher_id, course_id, section_id, id]);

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
        const { id } = req.params;
        
        const query = `DELETE FROM teacher_subjects WHERE id = $1 RETURNING *;`;
        const result = await db.query(query, [id]);

        if (result.rowCount === 0) return res.status(404).json({ error: "Asignación no encontrada" });
        
        res.status(200).json({ message: "Asignación eliminada", data: result.rows[0] });
    } catch (error) {
        console.error("❌ Error al eliminar asignación:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

export default router;