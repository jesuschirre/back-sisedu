import { db } from "../config/db.js";

export const CreateAcademicPeriods = async () => {
    const queryPeriods = `
        CREATE TABLE IF NOT EXISTS academic_periods (
            id SERIAL PRIMARY KEY,
            name VARCHAR(150) NOT NULL,
            start_date DATE,
            end_date DATE,
            status VARCHAR(50),
            year INTEGER,
            fk_school_id INTEGER REFERENCES school(id)
        );
    `;
    try {
        await db.query(queryPeriods);
        console.log("Tabla 'academic_periods' creada satisfactoriamente.");
    } catch (error) {
        console.error("Error al crear la tabla 'academic_periods':", error);
    }
}