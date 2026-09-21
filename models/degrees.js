import { db } from "../config/db.js";

export const CreateDegrees = async () => {
    const queryDegrees = `
        CREATE TABLE IF NOT EXISTS degrees (
            id SERIAL PRIMARY KEY,
            name VARCHAR(150) NOT NULL,
            fk_levels INTEGER REFERENCES levels(id),
            fk_school_id INTEGER REFERENCES school(id)
        );
    `;
    try {
        await db.query(queryDegrees);
        console.log("Tabla 'degrees' creada satisfactoriamente.");
    } catch (error) {
        console.error("Error al crear la tabla 'degrees':", error);
    }
}