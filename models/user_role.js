import { db } from "../config/db.js";

export const CreateUserRol = async () => {
    const queryuser_rol = `      
        CREATE TABLE IF NOT EXISTS user_rol (
            fk_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
            fk_rol_id INTEGER REFERENCES rol(id) ON DELETE CASCADE,
            fk_school_id INTEGER REFERENCES school(id),
            PRIMARY KEY (fk_user_id, fk_rol_id)
        );
    `;
    try {
        await db.query(queryuser_rol);
        console.log("Tabla 'user_rol' creada satisfactoriamente.");
    } catch (error) {   
        console.error("Error al crear la tabla 'user_rol':", error);
    }
}