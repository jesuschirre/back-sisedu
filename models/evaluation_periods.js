import { db } from "../config/db.js";

export const CreateEvaluationPeriods = async () => {
    const query = `
        CREATE TABLE IF NOT EXISTS periodos_evaluacion (
            id SERIAL PRIMARY KEY,
            tipo VARCHAR(20) NOT NULL CHECK (tipo IN ('bimestre', 'trimestre')),
            start_date DATE NOT NULL,
            end_date DATE NOT NULL,
            fk_academic_period_id INTEGER NOT NULL REFERENCES academic_periods(id),
            fk_school_id INTEGER REFERENCES school(id)
        );
    `;

    try {
        await db.query(query);
        console.log("Tabla 'periodos_evaluacion' creada satisfactoriamente.");
    } catch (error) {
        console.error("Error al crear la tabla 'periodos_evaluacion':", error);
    }
};
