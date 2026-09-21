import { db } from "../config/db.js";

export const CreateRolPermission = async () => {
    const queryrol_permission = `      
        CREATE TABLE IF NOT EXISTS rol_permission (
            fk_rol_id INTEGER REFERENCES rol(id) ON DELETE CASCADE,
            fk_permission_id INTEGER REFERENCES permission(id) ON DELETE CASCADE,
            fk_school_id INTEGER REFERENCES school(id),
            PRIMARY KEY (fk_rol_id, fk_permission_id)
        );
    `;
    try {
        await db.query(queryrol_permission);
        console.log("Tabla 'rol_permission' creada satisfactoriamente.");
    } catch (error) {
        console.error("Error al crear la tabla 'rol_permission':", error);
    }
}