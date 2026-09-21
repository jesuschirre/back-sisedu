import { db } from "../config/db.js";

export const CreateStudentParent = async () => {
    const querystudentparent = `      
        CREATE TABLE IF NOT EXISTS student_parent (
            fk_parent_id INTEGER REFERENCES parent(id) ON DELETE CASCADE,
            fk_student_id INTEGER REFERENCES student(id) ON DELETE CASCADE,
            PRIMARY KEY (fk_parent_id, fk_student_id)
        );
    `;
    try {
        await db.query(querystudentparent);
        console.log("Tabla 'student_parent' creada satisfactoriamente.");
    } catch (error) {
        console.error("Error al crear la tabla 'student_parent':", error);
    }
}