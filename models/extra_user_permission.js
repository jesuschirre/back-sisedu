import { db } from "../config/db.js";

export const CreateExtraUserPermission = async () => {
    const queryextra_user_permission = `      
        CREATE TABLE IF NOT EXISTS extra_user_permission (
            fk_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
            fk_permission_id INTEGER REFERENCES permission(id) ON DELETE CASCADE,
            tipo VARCHAR(10) CHECK (tipo IN ('conceder', 'denegar')) NOT NULL,
            PRIMARY KEY (fk_user_id, fk_permission_id),
            fk_school_id INTEGER REFERENCES school(id)
        );
    `;
    try {
        await db.query(queryextra_user_permission);
        console.log("Tabla 'extra_user_permission' creada satisfactoriamente.");
    } catch (error) {
        console.error("Error al crear la tabla 'extra_user_permission':", error);
    }
}