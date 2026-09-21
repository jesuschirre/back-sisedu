import { db } from "../config/db.js";

export const CreatePeople = async () => {
    const queryPeople = `
        CREATE TABLE IF NOT EXISTS people (
            id SERIAL PRIMARY KEY,
            name VARCHAR(150) NOT NULL,
            dni VARCHAR(8) NOT NULL UNIQUE,
            address VARCHAR(150),
            email VARCHAR(150) UNIQUE, 
            fk_school_id INTEGER REFERENCES school(id)
        );
    `;
    try {
        await db.query(queryPeople);
        console.log("Tabla 'people' creada o verificada exitosamente.");
    } catch (error) {
        console.error("Error al crear la tabla people:", error);
    }
}