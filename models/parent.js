import { db } from "../config/db.js";

export const CreateParent = async () => {
    const queryparent = `      
        CREATE TABLE IF NOT EXISTS parent (
            id SERIAL PRIMARY KEY,
            occupation VARCHAR(150), 
            fk_people_id INTEGER REFERENCES people(id) ON DELETE CASCADE
        );
    `;
    try {
        await db.query(queryparent);
        console.log("Tabla 'parent' creada satisfactoriamente.");
    } catch (error) {
        console.error("Error al crear la tabla 'parent':", error);
    }
}