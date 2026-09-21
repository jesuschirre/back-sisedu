import { db } from "../config/db.js";

export const CreateSchool = async () => {
    const sqlQuery = `
        CREATE TABLE IF NOT EXISTS school (
            id SERIAL PRIMARY KEY,
            name VARCHAR(150) NOT NULL,
            slug VARCHAR(150) UNIQUE,
            contact_email VARCHAR(150),
            status VARCHAR(20) CHECK (status IN ('activo', 'inactivo')) DEFAULT 'activo'
        );
    `;
    try {
        await db.query(sqlQuery);
        console.log("Tabla 'school' creada o verificada exitosamente.");
    } catch (error) {
        console.error("Error al crear la tabla school:", error);
    }
}