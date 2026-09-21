import { db } from "../config/db.js";

export const CreateSections = async () => {
    const querySections = `
        CREATE TABLE IF NOT EXISTS sections (
            id SERIAL PRIMARY KEY,
            name VARCHAR(150) NOT NULL,
            fk_degrees INTEGER REFERENCES degrees(id),
            fk_academic_period_id INTEGER REFERENCES academic_periods(id),
            capacity INTEGER,
            fk_tutor_id INTEGER REFERENCES teacher(id),
            fk_school_id INTEGER REFERENCES school(id)
        );
    `;
    try {
        await db.query(querySections);
        console.log("Tabla 'sections' creada satisfactoriamente.");
    } catch (error) {
        console.error("Error al crear la tabla 'sections':", error);
    }
}