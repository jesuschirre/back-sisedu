import { db } from "../config/db.js";

export const CreatePermission = async () => {
    const querypermission = `      
        CREATE TABLE IF NOT EXISTS permission (
            id SERIAL PRIMARY KEY,
            name VARCHAR(150) NOT NULL,
            description VARCHAR(255),
            codigo VARCHAR(50) UNIQUE NOT NULL
        );
    `;
    try {
        await db.query(querypermission);
        console.log("Tabla 'permission' creada satisfactoriamente.");
    } catch (error) {
        console.error("Error al crear la tabla 'permission':", error);
    }
}