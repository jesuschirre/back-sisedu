import { db } from "../config/db.js";

export const CreateLevels = async () => {
    const queryLevels = `
        CREATE TABLE IF NOT EXISTS levels (
            id SERIAL PRIMARY KEY,
            name VARCHAR(150) NOT NULL,
            fk_school_id INTEGER REFERENCES school(id)
        );
    `;
    try {
        await db.query(queryLevels);
        console.log("Tabla 'levels' creada satisfactoriamente.");
    } catch (error) {
        console.error("Error al crear la tabla 'levels':", error);
    }
}