import { db } from "../config/db.js";

export const CreateStaff = async () => {
    const querystaff = `      
        CREATE TABLE IF NOT EXISTS staff (
            id SERIAL PRIMARY KEY,
            fk_people_id INTEGER REFERENCES people(id) ON DELETE CASCADE,
            position VARCHAR(150) NOT NULL
        );
    `;
    try {
        await db.query(querystaff);
        console.log("Tabla 'staff' creada satisfactoriamente.");
    } catch (error) {
        console.error("Error al crear la tabla 'staff':", error);
    }
}