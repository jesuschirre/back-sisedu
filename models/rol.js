import { db } from "../config/db.js";

export const CreateRol = async () => {
    const queryrol = `      
        CREATE TABLE IF NOT EXISTS rol (
            id SERIAL PRIMARY KEY,
            name VARCHAR(150) UNIQUE NOT NULL,
            description VARCHAR(255),
            fk_school_id INTEGER REFERENCES school(id)
        );
    `;
    try {
        await db.query(queryrol);
        console.log("Tabla 'rol' creada satisfactoriamente.");
    } catch (error) {
        console.error("Error al crear la tabla 'rol':", error);
    }
}