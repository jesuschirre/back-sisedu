import { db } from "../config/db.js";

export const CreateTeacher = async () => {
    const queryteacher = `      
        CREATE TABLE IF NOT EXISTS teacher (
            id SERIAL PRIMARY KEY,
            hiring_date DATE DEFAULT CURRENT_DATE,
            specialty VARCHAR(150), 
            state VARCHAR(20) CHECK (state IN ('activo', 'inactivo', 'jubilado')) DEFAULT 'activo',
            fk_people_id INTEGER REFERENCES people(id) ON DELETE CASCADE
        );
    `;
    try {
        await db.query(queryteacher);
        console.log("Tabla 'teacher' creada satisfactoriamente.");
    } catch (error) {
        console.error("Error al crear la tabla 'teacher':", error);
    }
}