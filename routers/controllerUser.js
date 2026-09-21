import { db } from "../config/db.js";
import { Router } from 'express';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';

const router = Router();
const SECRET_KEY = 'CLAVE_SECRETA';

router.post("/login", async (req, res) => {
    try {
        const { username, password } = req.body;
        
        if (!username || !password) {
            return res.status(400).json({ error: "Faltan los datos requeridos" });
        }
        
        // Buscar por username en la base de datos
        const query = `SELECT * FROM users WHERE username = $1`;
        const result = await db.query(query, [username]);

        if (result.rowCount === 0) {
            return res.status(401).json({ error: "Usuario o contraseña incorrectos" });
        }

        const user = result.rows[0];

        // Comparar la contraseña ingresada con el hash de la BD de forma segura
        const isValidPassword = await bcrypt.compare(password, user.password_hash);
        if (!isValidPassword) {
            return res.status(401).json({ error: "Usuario o contraseña incorrectos" });
        }

        // Obtener los datos de la persona
        const queryPeople = `SELECT * FROM people WHERE id = $1`;
        const resultPeople = await db.query(queryPeople, [user.fk_people_id]);
        const person = resultPeople.rows[0];

        // Eliminar el password_hash del objeto antes de enviarlo
        delete user.password_hash;

        // Generar el El Token JWT
        const token = jwt.sign(
            { id: user.id, username: user.username, role: user.role }, 
            SECRET_KEY, 
            { expiresIn: '4h' } // El token durara 4 horas
        );

        // Usamos UPDATE para modificar un registro existente
        const queryLastAccess = `UPDATE users SET last_access = NOW() WHERE id = $1`;
        const resultLastAccess = await db.query(queryLastAccess, [user.id]);

        // Enviar la respuesta
        res.status(200).json({
            token: token,
            user: user,
            person: person
        });

    } catch (error) {
        console.error("❌ Error en el login:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

router.post("/register", async (req, res ) => {
    const client = await db.connect();

    try {
        const {
            name,
            dni,
            email,
            address,
            username,
            password,
            nameSchool,
            slugSchool,
            contactEmailSchool
        } = req.body;

        if (!name || !dni || !username || !password || !nameSchool || !slugSchool || !contactEmailSchool) {
            return res.status(400).json({ error: "Faltan datos obligatorios" });
        }

        const hashedPassword = await bcrypt.hash(password, 10);
        const emailToSave = email && email.trim() !== "" ? email : null;
        const addressToSave = address && address.trim() !== "" ? address : null;

        await client.query("BEGIN");

        const schoolResult = await client.query(
            `INSERT INTO school (name, slug, contact_email)
             VALUES ($1, $2, $3)
             RETURNING id, name, slug, contact_email, status`,
            [nameSchool, slugSchool, contactEmailSchool]
        );
        const schoolId = schoolResult.rows[0].id;

        const peopleResult = await client.query(
            `INSERT INTO people (name, dni, email, address, fk_school_id)
             VALUES ($1, $2, $3, $4, $5)
             RETURNING id, name, dni, email, address, fk_school_id`,
            [name, dni, emailToSave, addressToSave, schoolId]
        );
        const personId = peopleResult.rows[0].id;

        const userResult = await client.query(
            `INSERT INTO users (username, password_hash, fk_people_id)
             VALUES ($1, $2, $3)
             RETURNING id, username, state, fk_people_id`,
            [username, hashedPassword, personId]
        );

        await client.query("COMMIT");

        return res.status(201).json({
            message: "Registro creado con éxito",
            data: {
                school: schoolResult.rows[0],
                person: peopleResult.rows[0],
                user: userResult.rows[0]
            }
        });
    } catch (error) {
        await client.query("ROLLBACK");

        if (error.code === "23505") {
            return res.status(409).json({
                error: "El slug de la escuela, el DNI, el correo o el nombre de usuario ya se encuentran registrados."
            });
        }

        console.error("❌ Error al registrar la escuela y el usuario:", error);
        return res.status(500).json({ error: "Error interno del servidor" });
    } finally {
        client.release();
    }
})

router.get('/verify', (req, res) => {
    const authHeader = req.headers['authorization'];

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ mensaje: 'No autorizado, no hay token' });
    }

    const token = authHeader.split(' ')[1];

    jwt.verify(token, SECRET_KEY, (err, decoded) => {
        if (err) {
            return res.status(401).json({ mensaje: 'Token expirado o inválido' });
        }

        return res.status(200).json({
            valido: true,
            usuarioId: decoded.id,
            username: decoded.username,
            role: decoded.role
        });
    });
});

router.post('/logout', (req, res) => {
    const authHeader = req.headers['authorization'];

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(200).json({ mensaje: 'Sesión cerrada' });
    }

    const token = authHeader.split(' ')[1];

    jwt.verify(token, SECRET_KEY, (err) => {
        if (err) {
            return res.status(200).json({ mensaje: 'Sesión cerrada' });
        }

        return res.status(200).json({ mensaje: 'Sesión cerrada correctamente' });
    });
});

router.get("/:id", async (req, res) => {
    try {
        const query = `SELECT * FROM users WHERE fk_people_id = $1`;

        const result = await db.query(query, [req.params.id]);

        if (result.rowCount === 0) {
            return res.status(404).json({ error: "Usuario no encontrado" });
        }

        res.status(200).json({ data: result.rows[0] });
    } catch (error) {
        console.error("❌ Error al obtener el usuario:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Obtener los usuarios de una escuela específica
router.get('/', async (req, res) => {
    try {
        // Extraemos idSchool de la URL
        const { idSchool } = req.query;

        if (!idSchool) {
            return res.status(400).json({ error: "Falta el parámetro idSchool en la URL" });
        }
        const query = `
            SELECT 
                t1.id AS person_id, 
                t1.name, 
                t1.dni, 
                t1.email, 
                t1.address,
                t2.id AS user_id, 
                t2.username, 
                t2.state,
                t4.name AS role_name
            FROM people AS t1
            INNER JOIN users AS t2 
                ON t1.id = t2.fk_people_id
            LEFT JOIN user_rol AS t3 
                ON t2.id = t3.fk_user_id
            LEFT JOIN rol AS t4 
                ON t3.fk_rol_id = t4.id
            WHERE t1.fk_school_id = $1
            ORDER BY user_id DESC;
        `;
        
        const result = await db.query(query, [idSchool]);

        res.status(200).json(result.rows);

    } catch (error) {
        console.error("❌ Error al obtener los usuarios:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

// Crear Persona y Usuario
router.post('/', async (req, res) => {
    const client = await db.connect();

    try {
        const { name, dni, email, address, username, password, state, fk_school_id, fk_rol } = req.body;
        if (!name || !dni || !fk_school_id || !username || !password || !fk_rol) {
            return res.status(400).json({ error: "Faltan datos obligatorios (name, dni, fk_school_id, username, password, fk_rol)" });
        }

        const saltRounds = 10;
        const hashedPassword = await bcrypt.hash(password, saltRounds);

        await client.query('BEGIN');
        const emailToSave = email && email.trim() !== "" ? email : null;

        // Insertar en people
        const queryPeople = `
            INSERT INTO people (name, dni, email, address, fk_school_id)
            VALUES ($1, $2, $3, $4, $5)
            RETURNING id;
        `;
        const resPeople = await client.query(queryPeople, [name, dni, emailToSave, address, fk_school_id]);
        const newPersonId = resPeople.rows[0].id;

        // Insertar en users usando el hashedPassword
        const queryUser = `
            INSERT INTO users (username, password_hash, state, fk_people_id)
            VALUES ($1, $2, $3, $4)
            RETURNING id, username, state;
        `;
        const resUser = await client.query(queryUser, [username, hashedPassword, state, newPersonId]);
        const UserId = resUser.rows[0].id;

        // Insertar en user_rol
        const queryUserRol = `
            INSERT INTO user_rol (fk_user_id, fk_rol_id, fk_school_id)
            VALUES ($1, $2, $3);
        `;
        await client.query(queryUserRol, [UserId, fk_rol, fk_school_id]);
        
        await client.query('COMMIT');

        res.status(201).json({
            message: "Usuario creado con éxito",
            data: {
                person_id: newPersonId,
                rol_id: fk_rol,
                ...resUser.rows[0]
            }
        });
    } catch (error) {
        await client.query('ROLLBACK');
        
        if (error.code === '23505') {
            return res.status(409).json({ error: "El DNI o el nombre de usuario ya se encuentran registrados." });
        }

        console.error("❌ Error al crear el usuario:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    } finally {
        client.release();
    }
});

// Actualizar Persona y Usuario
router.put('/:id', async (req, res) => {
    const client = await db.connect();

    try {
        const userId = req.params.id;

        const { name, dni, email, address, username, state, fk_rol, password } = req.body;

        if (!name || !dni || !username) {
            return res.status(400).json({ error: "Faltan datos obligatorios (name, dni, username)" });
        }

        await client.query('BEGIN');

        const findUser = await client.query(`SELECT fk_people_id FROM users WHERE id = $1`, [userId]);
        
        if (findUser.rowCount === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: "Usuario no encontrado" });
        }
        
        const personId = findUser.rows[0].fk_people_id;
        const emailToSave = email && email.trim() !== "" ? email : null;

        // Se actualiza la tabla people
        const queryUpdatePeople = `
            UPDATE people 
            SET name = $1, dni = $2, email = $3, address = $4
            WHERE id = $5;
        `;
        await client.query(queryUpdatePeople, [name, dni, emailToSave, address, personId]);

        // Se actualiza la tabla users
        let resultUser;
        if (password) {
            const saltRounds = 10;
            const hashedPassword = await bcrypt.hash(password, saltRounds);
            
            const queryUpdateUserWithPass = `
                UPDATE users 
                SET username = $1, state = $2, password_hash = $3
                WHERE id = $4
                RETURNING id, username, state;
            `;
            resultUser = await client.query(queryUpdateUserWithPass, [username, state, hashedPassword, userId]);
        } else {
            const queryUpdateUser = `
                UPDATE users 
                SET username = $1, state = $2
                WHERE id = $3
                RETURNING id, username, state;
            `;
            resultUser = await client.query(queryUpdateUser, [username, state, userId]);
        }
        if (fk_rol) {
            const queryUpdateRol = `
                UPDATE user_rol 
                SET fk_rol_id = $1
                WHERE fk_user_id = $2;
            `;
            await client.query(queryUpdateRol, [fk_rol, userId]);
        }

        await client.query('COMMIT');

        res.status(200).json({
            message: "Usuario actualizado correctamente",
            data: {
                ...resultUser.rows[0],
                rol_id: fk_rol || "Mantenido sin cambios"
            }
        });

    } catch (error) {
        await client.query('ROLLBACK');
        
        if (error.code === '23505') {
            return res.status(409).json({ error: "El DNI o el nombre de usuario ya se encuentran registrados por otra persona." });
            console.error(error)
        }

        console.error("❌ Error al actualizar el usuario:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    } finally {
        client.release();
    }
});

// Eliminar Usuario
router.delete('/:id', async (req, res) => {
    try {
        const peopleId = req.params.id;
        
        const queryDelete = `
            DELETE FROM people 
            WHERE id = $1 
            RETURNING *;
        `;
        
        const result = await db.query(queryDelete, [peopleId]);

        if (result.rowCount === 0) {
            return res.status(404).json({ error: "Usuario no encontrado" });
        }

        res.status(200).json({
            message: "Usuario eliminado con éxito",
            data: result.rows[0]
        });

    } catch (error) {
        console.error("❌ Error al eliminar el usuario:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

export default router;