import crypto from 'node:crypto';
import request from 'supertest';
import bcrypt from 'bcrypt';
import app from '../app.js';
import { db } from '../config/db.js';

export { db };
export const api = () => request(app);

export const DEFAULT_PASSWORD = 'ClaveSegura123';

// Cada test usa su propia IP (X-Forwarded-For) para que el rate limit no se mezcle
let ipCounter = 0;
export const newIp = () => {
  ipCounter += 1;
  return `10.${Math.floor(ipCounter / 65000) % 250}.${Math.floor(ipCounter / 250) % 250}.${(ipCounter % 250) + 1}`;
};

// Sufijo aleatorio de 7 dígitos: cada archivo de test tiene su propio módulo,
// así que un contador se repetiría entre archivos (DNI y correos son únicos)
const used = new Set();
const next = () => {
  let v;
  do { v = String(crypto.randomInt(0, 10_000_000)).padStart(7, '0'); } while (used.has(v));
  used.add(v);
  return v;
};

export const createSchool = async (name = `Colegio ${next()}`) => {
  const { rows } = await db.query(
    `INSERT INTO school (name, slug, contact_email) VALUES ($1, $2, $3) RETURNING id`,
    [name, `slug-${next()}`, `contacto${next()}@example.com`],
  );
  return rows[0].id;
};

// permissions: 'all' (todo el catálogo), una lista de códigos, o [] (ninguno)
export const createRole = async (schoolId, name = `rol-${next()}`, permissions = []) => {
  const { rows } = await db.query(
    `INSERT INTO rol (name, fk_school_id) VALUES ($1, $2) RETURNING id`,
    [name, schoolId],
  );
  const rolId = rows[0].id;
  if (permissions === 'all') {
    await db.query(
      `INSERT INTO rol_permission (fk_rol_id, fk_permission_id, fk_school_id) SELECT $1, id, $2 FROM permission`,
      [rolId, schoolId],
    );
  } else if (permissions.length) {
    await db.query(
      `INSERT INTO rol_permission (fk_rol_id, fk_permission_id, fk_school_id)
       SELECT $1, id, $2 FROM permission WHERE codigo = ANY($3::text[])`,
      [rolId, schoolId, permissions],
    );
  }
  return rolId;
};

export const assignRole = (userId, rolId, schoolId) =>
  db.query(`INSERT INTO user_rol (fk_user_id, fk_rol_id, fk_school_id) VALUES ($1, $2, $3)`, [userId, rolId, schoolId]);

// tipo: 'conceder' o 'denegar'
export const setExtraPermission = (userId, codigo, tipo, schoolId) =>
  db.query(
    `INSERT INTO extra_user_permission (fk_user_id, fk_permission_id, tipo, fk_school_id)
     SELECT $1, id, $3, $4 FROM permission WHERE codigo = $2`,
    [userId, codigo, tipo, schoolId],
  );

export const createPerson = async (schoolId, name = 'Persona') => {
  const { rows } = await db.query(
    `INSERT INTO people (name, dni, fk_school_id) VALUES ($1, $2, $3) RETURNING id`,
    [name, `9${next()}`, schoolId],
  );
  return rows[0].id;
};

// Usuario con persona en un colegio (o superadmin sin colegio si schoolId es null).
// Si tiene colegio recibe un rol con los permisos indicados (por defecto todos).
export const createUser = async ({
  schoolId = null,
  password = DEFAULT_PASSWORD,
  cost = 4,
  isSuperadmin = false,
  state = 'activo',
  permissions = 'all',
} = {}) => {
  const email = `user${next()}@example.com`;
  const peopleId = schoolId ? await createPerson(schoolId) : null;
  const { rows } = await db.query(
    `INSERT INTO users (username, password_hash, state, fk_people_id, email, is_superadmin)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [`u${next()}`, await bcrypt.hash(password, cost), state, peopleId, email, isSuperadmin],
  );
  const userId = rows[0].id;
  let rolId = null;
  if (schoolId) {
    rolId = await createRole(schoolId, undefined, permissions);
    await assignRole(userId, rolId, schoolId);
  }
  return { id: userId, email, password, peopleId, schoolId, rolId };
};

export const refreshCookieFrom = (res) =>
  (res.headers['set-cookie'] || []).map((c) => c.split(';')[0]).find((c) => c.startsWith('rt='));

export const login = async ({ email, password }, ip = newIp()) => {
  const res = await api().post('/api/auth/login').set('X-Forwarded-For', ip).send({ email, password });
  return { res, token: res.body.accessToken, cookie: refreshCookieFrom(res) };
};

export const auth = (token) => ({ Authorization: `Bearer ${token}` });

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
