import { db } from "../config/db.js";

export const CreateGrades = async () => {
    const query = `
        CREATE TABLE IF NOT EXISTS calificaciones (
            id SERIAL PRIMARY KEY,
            fk_student_id INTEGER NOT NULL REFERENCES student(id),
            fk_course_id INTEGER NOT NULL REFERENCES courses(id),
            fk_periodo_evaluacion INTEGER NULL REFERENCES periodos_evaluacion(id),
            fk_academic_periods INTEGER NOT NULL REFERENCES academic_periods(id),
            nota NUMERIC(5, 2) NOT NULL,
            tipo_evaluacion VARCHAR(100) NOT NULL,
            fk_school_id INTEGER REFERENCES school(id)
        );
    `;

    try {
        await db.query(query);
        console.log("Tabla 'calificaciones' creada satisfactoriamente.");
    } catch (error) {
        console.error("Error al crear la tabla 'calificaciones':", error);
    }
};
