import { db } from "../config/db.js";

export const CreateTeacherSubjects = async () => {
    const queryTeacherSubjects = `
        CREATE TABLE IF NOT EXISTS teacher_subjects (
            id SERIAL PRIMARY KEY,
            teacher_id INTEGER REFERENCES teacher(id),
            course_id INTEGER REFERENCES courses(id),
            section_id INTEGER REFERENCES sections(id),
            fk_school_id INTEGER REFERENCES school(id)
        );
    `;
    try {
        await db.query(queryTeacherSubjects);
        console.log("Tabla 'teacher_subjects' creada satisfactoriamente.");
    } catch (error) {
        console.error("Error al crear la tabla 'teacher_subjects':", error);
    }
}