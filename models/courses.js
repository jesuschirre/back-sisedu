import { db } from "../config/db.js";

export const CreateCourses = async () => {
    const queryCourses = `
        CREATE TABLE IF NOT EXISTS courses (
            id SERIAL PRIMARY KEY,
            name VARCHAR(150) NOT NULL,
            description VARCHAR(255),
            fk_school_id INTEGER REFERENCES school(id)
        );
    `;
    try {
        await db.query(queryCourses);
        console.log("Tabla 'courses' creada satisfactoriamente.");
    } catch (error) {
        console.error("Error al crear la tabla 'courses':", error);
    }
}