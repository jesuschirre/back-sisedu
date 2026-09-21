import { db } from "../config/db.js";

export const CreateStudent = async () => {
    const queryStudent = `
        CREATE TABLE IF NOT EXISTS student (
            id SERIAL PRIMARY KEY,
            start_date DATE DEFAULT CURRENT_DATE,
            state VARCHAR(20) CHECK (state IN ('activo', 'inactivo', 'retirado', 'graduado')) DEFAULT 'activo',
            fk_people_id INTEGER REFERENCES people(id) ON DELETE CASCADE
        );
    `;
    try {
        await db.query(queryStudent);
        console.log("Tabla 'student' creada satisfactoriamente.");
    } catch (error) {
        console.error("Error al crear la tabla 'student':", error);
    }
}