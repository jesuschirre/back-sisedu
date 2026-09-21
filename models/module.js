import { db } from "../config/db.js";

export const CreateModule = async () => {
    const querymodule = `      
        CREATE TABLE IF NOT EXISTS module (
            id SERIAL PRIMARY KEY,
            name VARCHAR(150) UNIQUE NOT NULL
        );
    `;
    try {
        await db.query(querymodule);
        console.log("Tabla 'module' creada satisfactoriamente.");
    } catch (error) {
        console.error("Error al crear la tabla 'module':", error);
    }
}