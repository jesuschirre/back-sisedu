import { db } from "../config/db.js";

export const CreateUser = async () => {
    const queryuser = `      
        CREATE TABLE IF NOT EXISTS users (
            id SERIAL PRIMARY KEY,
            username VARCHAR(150) UNIQUE NOT NULL,
            password_hash VARCHAR(255) NOT NULL,
            state VARCHAR(20) CHECK (state IN ('activo', 'inactivo', 'bloqueado')) DEFAULT 'activo',
            last_access TIMESTAMP,
            fk_people_id INTEGER REFERENCES people(id) ON DELETE CASCADE
        );
    `;
    try {
        await db.query(queryuser);
        console.log("Tabla 'user' creada satisfactoriamente.");
    } catch (error) {
        console.error("Error al crear la tabla 'user':", error);
    }
}