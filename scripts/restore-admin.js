// Devuelve a un usuario todos los permisos de administrador de su colegio.
// Sirve para salir de un auto-bloqueo (por ejemplo, alguien se quitó un permiso de su propio rol).
//
// Uso: npm run restore-admin -- --user=correo@ejemplo.com
//
// Qué hace, en una sola transacción:
//   1. Busca el rol de sistema (administrador) del colegio del usuario. Si no existe, marca como
//      tal el rol "director"/"administrador" que haya, o crea uno nuevo llamado "Director".
//   2. Le devuelve al rol todos los permisos del catálogo.
//   3. Asigna ese rol al usuario (reemplaza el que tuviera) y borra sus permisos extra "denegar".
//   4. Activa la cuenta y quita el bloqueo por intentos fallidos.
// No toca la contraseña ni las sesiones. Queda registrado en la auditoría.
import { z } from 'zod';
import { db } from '../config/db.js';
import { logAuthEvent } from '../utils/audit.js';

const parseArgs = () => {
  const arg = process.argv.slice(2).find((a) => a.startsWith('--user='));
  const parsed = z.string().trim().toLowerCase().max(254).email().safeParse(arg?.slice('--user='.length) ?? '');
  if (!parsed.success) {
    throw new Error('Indica el correo del usuario: npm run restore-admin -- --user=correo@ejemplo.com');
  }
  return parsed.data;
};

const main = async () => {
  const email = parseArgs();
  const client = await db.connect();
  try {
    await client.query('BEGIN');

    const { rows: [user] } = await client.query(
      `SELECT u.id, u.username, u.state, u.is_superadmin, p.fk_school_id, s.name AS school_name
         FROM users u
         LEFT JOIN people p ON p.id = u.fk_people_id
         LEFT JOIN school s ON s.id = p.fk_school_id
        WHERE LOWER(u.email) = $1
        FOR UPDATE OF u`,
      [email],
    );
    if (!user) throw new Error(`No existe ningún usuario con el correo ${email}.`);
    if (!user.fk_school_id) {
      throw new Error('Ese usuario no pertenece a ningún colegio (es un superadmin de la plataforma): ya tiene todos los permisos.');
    }
    const schoolId = user.fk_school_id;

    // 1. Rol de sistema del colegio
    let { rows: [rol] } = await client.query(
      `SELECT id, name FROM rol WHERE fk_school_id = $1 AND is_system`, [schoolId],
    );
    if (!rol) {
      ({ rows: [rol] } = await client.query(
        `UPDATE rol SET is_system = true
          WHERE id = (SELECT id FROM rol WHERE fk_school_id = $1 AND LOWER(TRIM(name)) IN ('director', 'administrador')
                       ORDER BY id LIMIT 1)
          RETURNING id, name`,
        [schoolId],
      ));
    }
    if (!rol) {
      ({ rows: [rol] } = await client.query(
        `INSERT INTO rol (name, description, fk_school_id, is_system)
         VALUES ('Director', 'Administrador del colegio: todos los permisos', $1, true)
         RETURNING id, name`,
        [schoolId],
      ));
    }

    // 2. Todo el catálogo para el rol
    const { rowCount: added } = await client.query(
      `INSERT INTO rol_permission (fk_rol_id, fk_permission_id, fk_school_id)
       SELECT $1, p.id, $2 FROM permission p
       ON CONFLICT (fk_rol_id, fk_permission_id) DO NOTHING`,
      [rol.id, schoolId],
    );

    // 3. El rol para el usuario, sin permisos denegados
    await client.query(`DELETE FROM user_rol WHERE fk_user_id = $1`, [user.id]);
    await client.query(
      `INSERT INTO user_rol (fk_user_id, fk_rol_id, fk_school_id) VALUES ($1, $2, $3)`,
      [user.id, rol.id, schoolId],
    );
    const { rowCount: denies } = await client.query(
      `DELETE FROM extra_user_permission WHERE fk_user_id = $1 AND tipo = 'denegar'`, [user.id],
    );

    // 4. Cuenta activa y sin bloqueo
    await client.query(
      `UPDATE users SET state = 'activo', failed_login_attempts = 0, locked_until = NULL WHERE id = $1`,
      [user.id],
    );

    await client.query('COMMIT');
    await logAuthEvent({
      event: 'admin_restored', success: true, userId: user.id, schoolId,
      metadata: { via: 'script', rol_id: rol.id, permissions_added: added, denies_removed: denies },
    });

    console.log(`✅ ${user.username} (${email}) vuelve a ser administrador de «${user.school_name}».`);
    console.log(`   Rol: ${rol.name} · permisos devueltos al rol: ${added} · permisos denegados quitados: ${denies}.`);
    console.log('   Si tiene la sesión abierta, verá los permisos al recargar la página.');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

main()
  .catch((error) => {
    console.error(`❌ ${error.message}`);
    process.exitCode = 1;
  })
  .finally(() => db.end());
