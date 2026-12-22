import {
  api, auth, createSchool, createUser, db, DEFAULT_PASSWORD, login, newIp,
} from './helpers.js';

let schoolId;
let admin;
let adminToken;

beforeAll(async () => {
  schoolId = await createSchool();
  admin = await createUser({ schoolId }); // todos los permisos
  adminToken = (await login(admin)).token;
});
afterAll(() => db.end());

const tokenDe = (url) => new URL(url).hash.replace('#token=', '');
const forgot = (email, ip = newIp()) => api().post('/api/auth/forgot-password').set('X-Forwarded-For', ip).send({ email });
const check = (token) => api().post('/api/auth/password-reset/check').set('X-Forwarded-For', newIp()).send({ token });
const reset = (token, password) => api().post('/api/auth/password-reset').set('X-Forwarded-For', newIp()).send({ token, password });
const generar = (userId, token = adminToken) => api().post(`/api/users/${userId}/password-reset`).set(auth(token));
const resetTokens = (userId) => db.query(
  `SELECT token_hash, used_at, revoked_at, EXTRACT(EPOCH FROM (expires_at - created_at)) / 60 AS minutos
     FROM auth_tokens WHERE fk_user_id = $1 AND type = 'password_reset' ORDER BY id`,
  [userId],
);

describe('¿Olvidaste tu contraseña?', () => {
  test('responde lo mismo exista o no el correo', async () => {
    const user = await createUser({ schoolId, permissions: [] });
    const existe = await forgot(user.email);
    const noExiste = await forgot('nadie-aqui@example.com');
    expect(existe.status).toBe(200);
    expect(noExiste.status).toBe(200);
    expect(existe.body).toEqual(noExiste.body);
    expect(existe.body.url).toBeUndefined();
  });

  test('guarda el token hasheado, que vence en 1 hora, y anula el anterior', async () => {
    const user = await createUser({ schoolId, permissions: [] });
    await forgot(user.email);
    await forgot(user.email.toUpperCase());
    const { rows } = await resetTokens(user.id);
    expect(rows).toHaveLength(2);
    expect(rows[0].revoked_at).not.toBeNull(); // el primero quedó revocado
    expect(rows[0].used_at).toBeNull();
    expect(rows[1].used_at).toBeNull();
    expect(rows[1].token_hash).toHaveLength(64);
    expect(Math.round(Number(rows[1].minutos))).toBe(60);
  });

  test('no genera enlaces para cuentas inactivas o pendientes de invitación', async () => {
    const inactivo = await createUser({ schoolId, state: 'inactivo' });
    await forgot(inactivo.email);
    expect((await resetTokens(inactivo.id)).rows).toHaveLength(0);

    const pendiente = await createUser({ schoolId });
    await db.query('UPDATE users SET password_hash = NULL WHERE id = $1', [pendiente.id]);
    await forgot(pendiente.email);
    expect((await resetTokens(pendiente.id)).rows).toHaveLength(0);
  });

  test('rechaza un correo con formato inválido', async () => {
    expect((await forgot('no-es-correo')).status).toBe(400);
  });

  test('tiene límite de solicitudes por IP', async () => {
    const ip = newIp();
    const estados = [];
    for (let i = 0; i < 6; i += 1) estados.push((await forgot(`x${i}@example.com`, ip)).status);
    expect(estados.slice(0, 5).every((s) => s === 200)).toBe(true);
    expect(estados[5]).toBe(429);
  });

  test('queda en la auditoría sin guardar el correo intentado', async () => {
    await forgot('auditoria-secreta@example.com');
    const { rows } = await db.query(
      `SELECT metadata::text AS m FROM auth_audit_log WHERE event = 'password_reset_requested' AND success = false
        ORDER BY id DESC LIMIT 1`,
    );
    expect(rows[0].m).not.toContain('auditoria-secreta');
  });
});

describe('restablecer con el enlace', () => {
  test('flujo completo: el enlace sirve una sola vez y cierra las sesiones', async () => {
    const user = await createUser({ schoolId, permissions: [] });
    const { cookie } = await login(user);

    const gen = await generar(user.id);
    expect(gen.status).toBe(201);
    expect(gen.body.reset.url).toMatch(/\/restablecer#token=[A-Za-z0-9_-]+$/);
    const token = tokenDe(gen.body.reset.url);

    const ok = await check(token);
    expect(ok.status).toBe(200);
    expect(ok.body.email).toBe(user.email);

    expect((await reset(token, 'corta')).status).toBe(400);
    expect((await reset(token, 'NuevaClaveSegura789')).status).toBe(200);

    expect((await api().post('/api/auth/refresh').set('Cookie', cookie)).status).toBe(401);
    expect((await login({ email: user.email, password: DEFAULT_PASSWORD })).res.status).toBe(401);
    expect((await login({ email: user.email, password: 'NuevaClaveSegura789' })).res.status).toBe(200);

    // Un solo uso
    expect((await check(token)).status).toBe(400);
    expect((await reset(token, 'OtraClaveSegura000')).status).toBe(400);

    const { rows } = await db.query(
      `SELECT 1 FROM auth_audit_log WHERE event = 'password_change' AND success AND fk_user_id = $1`, [user.id],
    );
    expect(rows).toHaveLength(1);
  });

  test('también desbloquea una cuenta bloqueada por intentos fallidos', async () => {
    const user = await createUser({ schoolId, permissions: [] });
    await db.query(`UPDATE users SET failed_login_attempts = 5, locked_until = NOW() + interval '15 minutes' WHERE id = $1`, [user.id]);
    const token = tokenDe((await generar(user.id)).body.reset.url);
    expect((await reset(token, 'NuevaClaveSegura789')).status).toBe(200);
    expect((await login({ email: user.email, password: 'NuevaClaveSegura789' })).res.status).toBe(200);
  });

  test('un enlace vencido no sirve', async () => {
    const user = await createUser({ schoolId, permissions: [] });
    const token = tokenDe((await generar(user.id)).body.reset.url);
    await db.query(`UPDATE auth_tokens SET expires_at = NOW() - interval '1 minute' WHERE fk_user_id = $1 AND type = 'password_reset'`, [user.id]);
    expect((await check(token)).status).toBe(400);
    expect((await reset(token, 'NuevaClaveSegura789')).status).toBe(400);
  });

  test('un token inventado da el mismo error que uno vencido', async () => {
    const a = await check('a'.repeat(43));
    const b = await check('corto');
    expect(a.status).toBe(400);
    expect(b.body).toEqual(a.body);
  });

  test('un enlace de invitación no sirve para restablecer', async () => {
    const res = await api().post('/api/users').set(auth(adminToken)).send({
      name: 'Inv', dni: `6${String(Date.now()).slice(-7)}`, email: `invr${Date.now()}@example.com`,
      username: `invr${Date.now()}`, fk_rol: admin.rolId,
    });
    expect(res.status).toBe(201);
    expect((await check(tokenDe(res.body.invitation.url))).status).toBe(400);
  });
});

describe('enlace generado por el administrador', () => {
  test('el administrador ya no puede escribir la contraseña de otro', async () => {
    const user = await createUser({ schoolId, permissions: [] });
    const { rows } = await db.query('SELECT name, dni FROM people WHERE id = $1', [user.peopleId]);
    const upd = await api().put(`/api/users/${user.id}`).set(auth(adminToken)).send({
      name: rows[0].name, dni: rows[0].dni, email: user.email, username: `x${user.id}`, state: 'activo',
      password: 'IntentoDeFijarla1',
    });
    expect(upd.status).toBe(400);
    expect((await login(user)).res.status).toBe(200);
  });

  test('exige usuarios.editar', async () => {
    const soloCrear = await createUser({ schoolId, permissions: ['usuarios.ver', 'usuarios.crear'] });
    const target = await createUser({ schoolId, permissions: [] });
    const { token } = await login(soloCrear);
    expect((await generar(target.id, token)).status).toBe(403);
  });

  test('no sirve para uno mismo, para otro colegio ni para cuentas pendientes', async () => {
    expect((await generar(admin.id)).status).toBe(403);

    const otro = await createUser({ schoolId: await createSchool() });
    expect((await generar(otro.id)).status).toBe(404);

    const pendiente = await createUser({ schoolId, permissions: [] });
    await db.query('UPDATE users SET password_hash = NULL WHERE id = $1', [pendiente.id]);
    expect((await generar(pendiente.id)).status).toBe(409);
  });
});

describe('anti-escalada sobre otras cuentas', () => {
  let editor;
  let editorToken;
  let director;

  beforeAll(async () => {
    editor = await createUser({ schoolId, permissions: ['usuarios.ver', 'usuarios.editar', 'usuarios.eliminar', 'usuarios.crear'] });
    editorToken = (await login(editor)).token;
    director = await createUser({ schoolId }); // todos los permisos
  });

  test('no puede restablecer la contraseña de alguien con más permisos', async () => {
    expect((await generar(director.id, editorToken)).status).toBe(403);
  });

  test('no puede cambiarle el correo a alguien con más permisos', async () => {
    const { rows } = await db.query('SELECT name, dni FROM people WHERE id = $1', [director.peopleId]);
    const upd = await api().put(`/api/users/${director.id}`).set(auth(editorToken)).send({
      name: rows[0].name, dni: rows[0].dni, email: `robado${director.id}@example.com`,
      username: `d${director.id}`, state: 'activo',
    });
    expect(upd.status).toBe(403);
    const { rows: u } = await db.query('SELECT email FROM users WHERE id = $1', [director.id]);
    expect(u[0].email).toBe(director.email);
  });

  test('no puede borrar a alguien con más permisos', async () => {
    expect((await api().delete(`/api/users/${director.peopleId}`).set(auth(editorToken))).status).toBe(403);
  });

  test('sí puede gestionar a alguien con iguales o menos permisos', async () => {
    const menor = await createUser({ schoolId, permissions: ['usuarios.ver'] });
    expect((await generar(menor.id, editorToken)).status).toBe(201);
  });
});
