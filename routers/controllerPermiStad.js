import { db } from "../config/db.js";
import { Router } from "express";
import { checkIdParam } from '../middleware/validate.js';

const router = Router();
router.param('id', checkIdParam);

router.get("/", async (req, res) => {
    try {
        const { fk_school_id } = req.query;
        
        if (!fk_school_id || fk_school_id === 'undefined') {
            return res.status(400).json({ error: "Falta el parámetro fk_school_id en la URL" });
        }

        const queryRol = `
            SELECT count(*) FROM rol WHERE fk_school_id = $1
        `;
        const queryPermisos = `
            SELECT count(*) FROM permission
        `;
        const queryModules = `
            SELECT count(*) FROM module
        `;

        const [resRol, resPermisos, resModules] = await Promise.all([
            db.query(queryRol, [fk_school_id]),
            db.query(queryPermisos),
            db.query(queryModules)
        ]);

        res.status(200).json({
            data: {
                total_roles: parseInt(resRol.rows[0].count),
                total_permissions: parseInt(resPermisos.rows[0].count),
                total_modules: parseInt(resModules.rows[0].count)
            }
        });

    } catch (error) {
        console.error("❌ Error al obtener las estadísticas de seguridad:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

export default router;