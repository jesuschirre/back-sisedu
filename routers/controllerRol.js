import { db } from "../config/db.js";
import { Router } from "express";
import { actorCanAssignRole, actorHasPermissionIds, ESCALATION_ERROR } from "../middleware/permissions.js";
import { isSystemRole, userHasRole, criticalPermissionsRemoved, SYSTEM_ROLE_ERROR, OWN_CRITICAL_ERROR, OWN_ROLE_DELETE_ERROR } from '../utils/admins.js';
import { validate, checkIdParam } from '../middleware/validate.js';
import { rolSchema } from '../validation/schemas.js';

const router = Router();
router.param('id', checkIdParam);

// listPermiss debe ser una lista de ids enteros de permisos (puede estar vacía)
const validPermissionList = (list) =>
    Array.isArray(list) && list.length <= 500 && list.every((id) => Number.isInteger(Number(id)) && Number(id) > 0);

// Obtener roles y sus permisos por escuela
router.get("/", async (req , res) => {
    try {
        const { fk_school_id } = req.query;

        if (!fk_school_id || fk_school_id === 'undefined') {
            return res.status(400).json({ error: "Falta el parámetro fk_school_id en la URL" });
        }
        const queryRol = `
            SELECT 
                r.id, r.name, r.description, r.fk_school_id, r.is_system,
                COALESCE(json_agg(rp.fk_permission_id) FILTER (WHERE rp.fk_permission_id IS NOT NULL), '[]') AS permissions
            FROM rol r
            LEFT JOIN rol_permission rp ON r.id = rp.fk_rol_id
            WHERE r.fk_school_id = $1
            GROUP BY r.id
            ORDER BY r.id DESC;
        `;
        const result = await db.query(queryRol, [fk_school_id]);

        res.status(200).json({
            data: result.rows
        });

    } catch (error) {
        console.error("❌ Error al obtener los roles: ", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Crear un rol y asignar permisos
router.post("/", validate(rolSchema), async (req, res) => {
    const client = await db.connect();

    try {
        const { name, description, fk_school_id, listPermiss } = req.body;

        if (!name || !fk_school_id || !listPermiss) {
            return res.status(400).json({ error: "Faltan datos obligatorios (name, fk_school_id, listPermiss)" });
        }

        if (!validPermissionList(listPermiss)) {
            return res.status(400).json({ error: "listPermiss debe ser una lista de ids de permisos" });
        }
        // Anti-escalada: solo se pueden dar permisos que uno mismo tiene
        if (!(await actorHasPermissionIds(req.auth, listPermiss))) {
            return res.status(403).json(ESCALATION_ERROR);
        }


        await client.query("BEGIN");

        // Crear el Rol
        const queryCreate = `
            INSERT INTO rol (name, description, fk_school_id)
            VALUES ($1, $2, $3)
            RETURNING *;
        `;
        const resultRol = await client.query(queryCreate, [name, description, fk_school_id]);
        const idRol = resultRol.rows[0].id;

        // crear los rol_permission
        if (listPermiss && Array.isArray(listPermiss) && listPermiss.length > 0) {
            const queryListPer = `
                INSERT INTO rol_permission (fk_rol_id, fk_permission_id, fk_school_id)
                VALUES ($1, $2, $3);
            `;
            for (const idPermission of listPermiss) {
                await client.query(queryListPer, [idRol, idPermission, fk_school_id]);
            }
        }

        await client.query("COMMIT");

        res.status(201).json({
            message: "Rol y permisos creados con éxito",
            data: {
                ...resultRol.rows[0],
                permissions: listPermiss || []
            }
        });

    } catch (error) {
        await client.query("ROLLBACK");

        if (error.code === '23503') {
            return res.status(400).json({ error: "Uno de los permisos no existe" });
        }

        if (error.code === '23505') {
            return res.status(409).json({ error: "El nombre del rol ya existe en esta escuela." });
        }
        
        console.error("❌ Error al crear el rol: ", error);
        res.status(500).json({ error: "Error interno del servidor" });
    } finally {
        client.release();
    }
});

// Actualizar rol y sus permisos
router.put("/:id", validate(rolSchema), async (req, res) => {
    const client = await db.connect();

    try {
        const rolId = req.params.id;
        const { name, description, fk_school_id, listPermiss } = req.body;

        // El rol de administrador del colegio no se toca por la API (tiene todos los permisos siempre)
        if (await isSystemRole(db, rolId)) {
            return res.status(403).json(SYSTEM_ROLE_ERROR);
        }

        // Tampoco se puede modificar un rol que tiene permisos que uno no tiene (p. ej. vaciar el de director)
        if (!(await actorCanAssignRole(req.auth, rolId))) {
            return res.status(403).json(ESCALATION_ERROR);
        }

        if (!name || !fk_school_id || !listPermiss) {
            return res.status(400).json({ error: "El nombre, fk_school_id y la lista de Permisos son obligatorios" });
        }

        if (!validPermissionList(listPermiss)) {
            return res.status(400).json({ error: "listPermiss debe ser una lista de ids de permisos" });
        }
        // Anti-escalada: solo se pueden dar permisos que uno mismo tiene
        if (!(await actorHasPermissionIds(req.auth, listPermiss))) {
            return res.status(403).json(ESCALATION_ERROR);
        }

        // Nadie se quita permisos críticos (roles y usuarios) a través de su propio rol
        if (!req.auth.isSuperadmin && await userHasRole(db, req.auth.userId, rolId)
            && (await criticalPermissionsRemoved(db, rolId, listPermiss)).length > 0) {
            return res.status(403).json(OWN_CRITICAL_ERROR);
        }

        await client.query("BEGIN");

        // Actualizar datos básicos del rol
        const queryUpdate = `
            UPDATE rol 
            SET name = $1, description = $2
            WHERE id = $3 AND fk_school_id = $4
            RETURNING *;
        `;
        const resultRol = await client.query(queryUpdate, [name, description, rolId, req.auth.schoolId]);

        if (resultRol.rowCount === 0) {
            await client.query("ROLLBACK");
            return res.status(404).json({ error: "Rol no encontrado" });
        }

        // Actualizar permisos
        if (listPermiss && Array.isArray(listPermiss)) {
            // Se borra los permisos actuales de este rol
            await client.query(`DELETE FROM rol_permission WHERE fk_rol_id = $1`, [rolId]);
            
            // Se inserta la nueva lista de permisos
            if (listPermiss.length > 0) {
                const queryListPer = `
                    INSERT INTO rol_permission (fk_rol_id, fk_permission_id, fk_school_id)
                    VALUES ($1, $2, $3);
                `;
                for (const idPermission of listPermiss) {
                    await client.query(queryListPer, [rolId, idPermission, fk_school_id]);
                }
            }
        }

        await client.query("COMMIT");

        res.status(200).json({
            message: "Rol actualizado correctamente",
            data: {
                ...resultRol.rows[0],
                permissions: listPermiss || []
            }
        });

    } catch (error) {
        await client.query("ROLLBACK");

        if (error.code === '23503') {
            return res.status(400).json({ error: "Uno de los permisos no existe" });
        }

        if (error.code === '23505') {
            return res.status(409).json({ error: "Ya existe otro rol con ese nombre." });
        }
        
        console.error("❌ Error al actualizar el rol: ", error);
        res.status(500).json({ error: "Error interno del servidor" });
    } finally {
        client.release();
    }
});

// Eliminar un rol
router.delete("/:id", async (req, res) => {
    try {
        const rolId = req.params.id;

        if (await isSystemRole(db, rolId)) {
            return res.status(403).json(SYSTEM_ROLE_ERROR);
        }
        if (!req.auth.isSuperadmin && await userHasRole(db, req.auth.userId, rolId)) {
            return res.status(403).json(OWN_ROLE_DELETE_ERROR);
        }

        // No se puede borrar un rol que tiene permisos que uno no tiene
        if (!(await actorCanAssignRole(req.auth, rolId))) {
            return res.status(403).json(ESCALATION_ERROR);
        }

        const queryDelete = `
            DELETE FROM rol 
            WHERE id = $1 AND fk_school_id = $2
            RETURNING *;
        `;
        
        const result = await db.query(queryDelete, [rolId, req.auth.schoolId]);

        if (result.rowCount === 0) {
            return res.status(404).json({ error: "Rol no encontrado" });
        }

        res.status(200).json({
            message: "Rol y sus permisos eliminados con éxito",
            data: result.rows[0]
        });

    } catch (error) {
        console.error("❌ Error al eliminar el rol: ", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

export default router;