// Crea un superadmin de la plataforma, o convierte en superadmin a un usuario existente.
// Uso: npm run create-superadmin
import readline from 'node:readline';
import { z } from 'zod';
import { db } from '../config/db.js';
import { hashPassword } from '../utils/password.js';
import { logAuthEvent } from '../utils/audit.js';
import { passwordProblem } from '../utils/passwordPolicy.js';

const MIN_PASSWORD = 12; // más exigente que para usuarios normales: es la cuenta con más poder

const ask = (question, { hidden = false } = {}) =>
  new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      // No mostrar lo que se escribe (solo la pregunta)
      rl._writeToOutput = (str) => {
        if (str.includes(question)) rl.output.write(str);
      };
    }
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer);
    });
  });

const askPassword = async () => {
  const password = await ask(`Contraseña (mínimo ${MIN_PASSWORD} caracteres): `, { hidden: true });
  if (password.length < MIN_PASSWORD || password.length > 128) {
    throw new Error(`La contraseña debe tener entre ${MIN_PASSWORD} y 128 caracteres.`);
  }
  const problem = passwordProblem(password);
  if (problem) throw new Error(`${problem}.`);
  const confirm = await ask('Repite la contraseña: ', { hidden: true });
  if (password !== confirm) throw new Error('Las contraseñas no coinciden.');
  return password;
};

const yes = (answer) => ['s', 'si', 'sí', 'y', 'yes'].includes(answer.trim().toLowerCase());

const main = async () => {
  const emailInput = await ask('Correo del superadmin: ');
  const parsed = z.string().trim().toLowerCase().max(254).email().safeParse(emailInput);
  if (!parsed.success) throw new Error('Correo inválido.');
  const email = parsed.data;

  const { rows } = await db.query(
    `SELECT id, username, is_superadmin FROM users WHERE LOWER(email) = $1`,
    [email],
  );
  const existing = rows[0];

  if (existing) {
    if (existing.is_superadmin) {
      console.log(`El usuario "${existing.username}" ya es superadmin. No se cambió nada.`);
      return;
    }
    const ok = await ask(`Ya existe el usuario "${existing.username}" con ese correo. ¿Convertirlo en superadmin? (s/N): `);
    if (!yes(ok)) {
      console.log('Cancelado.');
      return;
    }
    const changePass = await ask('¿Quieres cambiarle también la contraseña? (s/N): ');
    if (yes(changePass)) {
      const hash = await hashPassword(await askPassword());
      await db.query(
        `UPDATE users SET password_hash = $2, password_changed_at = NOW(), token_version = token_version + 1 WHERE id = $1`,
        [existing.id, hash],
      );
      await db.query(`UPDATE refresh_tokens SET revoked_at = NOW() WHERE fk_user_id = $1 AND revoked_at IS NULL`, [existing.id]);
    }
    await db.query(`UPDATE users SET is_superadmin = true WHERE id = $1`, [existing.id]);
    await logAuthEvent({ event: 'superadmin_granted', success: true, userId: existing.id, metadata: { via: 'cli' } });
    console.log(`✅ "${existing.username}" ahora es superadmin.`);
    return;
  }

  const hash = await hashPassword(await askPassword());
  const { rows: created } = await db.query(
    `INSERT INTO users (username, email, password_hash, is_superadmin, email_verified_at, password_changed_at)
     VALUES ($1, $1, $2, true, NOW(), NOW())
     RETURNING id`,
    [email, hash],
  );
  await logAuthEvent({ event: 'superadmin_created', success: true, userId: created[0].id, metadata: { via: 'cli' } });
  console.log(`✅ Superadmin creado (id ${created[0].id}). Inicia sesión con ${email}.`);
};

main()
  .catch((error) => {
    console.error(`❌ ${error.message}`);
    process.exitCode = 1;
  })
  .finally(() => db.end());
