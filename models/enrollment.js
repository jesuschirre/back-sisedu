import { db } from "../config/db.js";

export const CreateEnrollment = async (params) => {
    const queryEnrollment = `
        CREATE TABLE IF NOT EXISTS enrollment (
            id SERIAL PRIMARY KEY,
            date DATE,
            status VARCHAR(50),
            fk_school_id INTEGER REFERENCES school(id),
            fk_student_id INTEGER REFERENCES student(id),
            fk_academic_periods INTEGER REFERENCES academic_periods(id)
        );
    `
    try {
        await db.query(queryEnrollment);
        console.log("Tabla 'enrollment' creada satisfactoriamente.");
    } catch (error) {
        console.error("Error al crear la tabla 'enrollment':", error);
    }
}