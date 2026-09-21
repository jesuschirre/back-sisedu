import { db } from "../config/db.js";

export const CreateAttendance = async () => {
    const query = `
        CREATE TABLE IF NOT EXISTS asistencias (
            id SERIAL PRIMARY KEY,
            fk_student_id INTEGER NOT NULL REFERENCES student(id),
            date DATE NOT NULL,
            status VARCHAR(20) NOT NULL CHECK (status IN ('presente', 'tarde', 'falta', 'justificado')),
            fk_school_id INTEGER REFERENCES school(id)
        );
    `;

    try {
        await db.query(query);
        console.log("Tabla 'asistencias' creada satisfactoriamente.");
    } catch (error) {
        console.error("Error al crear la tabla 'asistencias':", error);
    }
};
