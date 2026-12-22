import { db } from "../config/db.js";
import { Router } from "express";
import { requireSuperadmin } from '../middleware/auth.js';
import { validate, checkIdParam } from '../middleware/validate.js';
import { moduleSchema } from '../validation/schemas.js';

const router = Router();
router.param('id', checkIdParam);


// Obtener todos los módulos
router.get("/", async (req, res) => {
    try {
        const queryModule = `
            SELECT * FROM module; 
        `;
        const result = await db.query(queryModule);

        res.status(200).json({
            data: result.rows
        });

    } catch (error) {
        console.error("❌ Error al obtener los módulos: ", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

//  Crear un nuevo módulo
router.post("/", requireSuperadmin, validate(moduleSchema), async (req, res) => {
    try {
        const { name } = req.body;
        
        if (!name) {
            return res.status(400).json({ error: "El nombre (name) es obligatorio" });
        }

        const queryCreate = `
            INSERT INTO module (name)
            VALUES ($1)
            RETURNING *;
        `;
        
        const result = await db.query(queryCreate, [name]);

        res.status(201).json({
            message: "Módulo creado con éxito",
            data: result.rows[0]
        });

    } catch (error) {
        if (error.code === '23505') {
            return res.status(409).json({ error: "El nombre de este módulo ya existe." });
        }
        
        console.error("❌ Error al crear el módulo: ", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Actualizar un módulo existente
router.put("/:id", requireSuperadmin, validate(moduleSchema), async (req, res) => {
    try {
        const moduleId = req.params.id;
        const { name } = req.body;

        if (!name) {
            return res.status(400).json({ error: "El nombre (name) es obligatorio" });
        }

        const queryUpdate = `
            UPDATE module 
            SET name = $1
            WHERE id = $2
            RETURNING *;
        `;
        
        const result = await db.query(queryUpdate, [name, moduleId]);

        if (result.rowCount === 0) {
            return res.status(404).json({ error: "Módulo no encontrado" });
        }

        res.status(200).json({
            message: "Módulo actualizado correctamente",
            data: result.rows[0]
        });

    } catch (error) {
        if (error.code === '23505') {
            return res.status(409).json({ error: "Ya existe otro módulo con ese nombre." });
        }
        
        console.error("❌ Error al actualizar el módulo: ", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Eliminar un módulo
router.delete("/:id", requireSuperadmin, async (req, res) => {
    try {
        const moduleId = req.params.id;

        const queryDelete = `
            DELETE FROM module 
            WHERE id = $1 
            RETURNING *;
        `;
        
        const result = await db.query(queryDelete, [moduleId]);

        if (result.rowCount === 0) {
            return res.status(404).json({ error: "Módulo no encontrado" });
        }

        res.status(200).json({
            message: "Módulo eliminado con éxito",
            data: result.rows[0]
        });

    } catch (error) {
        console.error("❌ Error al eliminar el módulo: ", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

export default router;