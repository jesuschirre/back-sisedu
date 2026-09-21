import { db } from "../config/db.js";
import { Router } from "express";

const router = Router();

// Obtener catalogo de permisos
router.get("/", async (req, res) => {
    try {
        const queryPermission = `SELECT * FROM permission;`;
        
        const result = await db.query(queryPermission);

        res.status(200).json({
            data: result.rows
        });

    } catch (error) {
        console.error("❌ Error al obtener los permisos: ", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Crear un nuevo permiso
router.post("/", async (req, res) => {
    try {
        const { name, description, codigo } = req.body;

        if (!name || !codigo) {
            return res.status(400).json({ error: "Faltan datos obligatorios (name, codigo)" });
        }

        const queryCreate = `
            INSERT INTO permission (name, description, codigo)
            VALUES ($1, $2, $3)
            RETURNING *;
        `;
        
        const result = await db.query(queryCreate, [name, description, codigo]);

        res.status(201).json({
            message: "Permiso creado con éxito",
            data: result.rows[0]
        });

    } catch (error) {
        if (error.code === '23505') {
            return res.status(409).json({ error: "El código de este permiso ya existe." });
        }
        
        console.error("❌ Error al crear el permiso: ", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// ctualizar un permiso existente
router.put("/:id", async (req, res) => {
    try {
        const permissionId = req.params.id;
        const { name, description, codigo } = req.body;

        if (!name || !codigo) {
            return res.status(400).json({ error: "El nombre y el código son obligatorios" });
        }

        const queryUpdate = `
            UPDATE permission 
            SET name = $1, description = $2, codigo = $3
            WHERE id = $4
            RETURNING *;
        `;
        
        const result = await db.query(queryUpdate, [name, description, codigo, permissionId]);

        if (result.rowCount === 0) {
            return res.status(404).json({ error: "Permiso no encontrado" });
        }

        res.status(200).json({
            message: "Permiso actualizado correctamente",
            data: result.rows[0]
        });

    } catch (error) {
        if (error.code === '23505') {
            return res.status(409).json({ error: "Ya existe otro permiso con ese código." });
        }
        
        console.error("❌ Error al actualizar el permiso: ", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Eliminar un permiso
router.delete("/:id", async (req, res) => {
    try {
        const permissionId = req.params.id;

        const queryDelete = `
            DELETE FROM permission 
            WHERE id = $1 
            RETURNING *;
        `;
        
        const result = await db.query(queryDelete, [permissionId]);

        if (result.rowCount === 0) {
            return res.status(404).json({ error: "Permiso no encontrado" });
        }

        res.status(200).json({
            message: "Permiso eliminado con éxito",
            data: result.rows[0]
        });

    } catch (error) {
        console.error("❌ Error al eliminar el permiso: ", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

export default router;