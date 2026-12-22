import {
  api, auth, createRole, createSchool, createUser, db, login, newIp,
} from './helpers.js';

let schoolId;
let admin;
let adminToken;
let docenteRol;

beforeAll(async () => {
  schoolId = await createSchool();
  admin = await createUser({ schoolId }); // todos los permisos
  adminToken = (await login(admin)).token;
  docenteRol = await createRole(schoolId, 'Docente', ['estudiantes.ver']);
});
afterAll(() => db.end());

let n = 0;
const nuevoUsuario = (extra = {}) => {
  n += 1;
  const s = `${Date.now() % 1e7}${n}`;
  return {
    name: 'Invitado', dni: `7${s.slice(-7).padStart(7, '0')}`, email: `inv${s}@example.com`,
    username: `inv${s}`, fk_rol: docenteRol, ...extra,
  };
};
const tokenDe = (url) => new URL(url).hash.replace('#token=', '');
const check = (token) => api().post('/api/auth/invitation/check').set('X-Forwarded-For', newIp()).send({ token });
const accept = (token, password) => api().post('/api/auth/invitation/accept').set('X-Forwarded-For', newIp()).send({ token, password });
const crear = (body, token = adminToken) => api().post('/api/users').set(auth(token)).send(body);

describe('crear usuario por invitación', () => {
  test('el usuario queda pendiente, sin contraseña, y no puede iniciar sesión', async () => {
    const body = nuevoUsuario({ password: 'IgnoradaPorElServidor1' });
    const res = await crear(body);
    expect(res.status).toBe(201);
    expect(res.body.data.pending_invitation).toBe(true);
    expect(res.body.invitation.url).toMatch(/\/invitacion#token=[A-Za-z0-9_-]+$/);

    const { rows } = await db.query('SELECT password_hash FROM users WHERE id = $1', [res.body.data.id]);
    expect(rows[0].password_hash).toBeNull();
    expect((await login({ email: body.email, password: 'IgnoradaPorElServidor1' })).res.status).toBe(401);

    const list = await api().get('/api/users').set(auth(adminToken));
    expect(list.body.find((u) => u.user_id === res.body.data.id).pending_invitation).toBe(true);
  });

  test('el token se guarda hasheado y vence en 48 horas', async () => {
    const res = await crear(nuevoUsuario());
    const raw = tokenDe(res.body.invitation.url);
    const { rows } = await db.query(
      `SELECT token_hash, EXTRACT(EPOCH FROM (expires_at - created_at)) / 3600 AS horas
         FROM auth_tokens WHERE fk_user_id = $1 AND type = 'invitation'`,
      [res.body.data.id],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).not.toBe(raw);
    expect(rows[0].token_hash).toHaveLength(64);
    expect(Math.round(Number(rows[0].horas))).toBe(48);
  });

  test('exige correo válido', async () => {
    expect((await crear(nuevoUsuario({ email: undefined }))).status).toBe(400);
    expect((await crear(nuevoUsuario({ email: 'no-es-correo' }))).status).toBe(400);
  });
});

describe('aceptar la invitación', () => {
  test('flujo completo: ver datos, crear contraseña, iniciar sesión', async () => {
    const body = nuevoUsuario();
    const res = await crear(body);
    const token = tokenDe(res.body.invitation.url);

    const info = await check(token);
    expect(info.status).toBe(200);
    expect(info.body).toEqual({ name: 'Invitado', email: body.email, school: expect.any(String) });

    expect((await accept(token, 'corta')).status).toBe(400);
    const ok = await accept(token, 'MiClaveNueva123');
    expect(ok.status).toBe(200);

    const { rows } = await db.query('SELECT email_verified_at FROM users WHERE id = $1', [res.body.data.id]);
    expect(rows[0].email_verified_at).not.toBeNull();

    const sesion = await login({ email: body.email, password: 'MiClaveNueva123' });
    expect(sesion.res.status).toBe(200);
    expect(sesion.res.body.permissions).toEqual(['estudiantes.ver']);
  });

  test('es de un solo uso', async () => {
    const res = await crear(nuevoUsuario());
    const token = tokenDe(res.body.invitation.url);
    expect((await accept(token, 'MiClaveNueva123')).status).toBe(200);
    expect((await accept(token, 'OtraClave999')).status).toBe(400);
    expect((await check(token)).status).toBe(400);
  });

  test('un enlace vencido no sirve', async () => {
    const res = await crear(nuevoUsuario());
    await db.query(`UPDATE auth_tokens SET expires_at = NOW() - interval '1 minute' WHERE fk_user_id = $1`, [res.body.data.id]);
    const token = tokenDe(res.body.invitation.url);
    expect((await check(token)).status).toBe(400);
    expect((await accept(token, 'MiClaveNueva123')).status).toBe(400);
  });

  test('tokens inventados o mal formados dan el mismo error', async () => {
    const a = await check('x'.repeat(43));
    const b = await check('<script>');
    expect(a.status).toBe(400);
    expect(b.status).toBe(400);
    expect(a.body.error).toBe(b.body.error);
  });

  test('regenerar el enlace anula el anterior', async () => {
    const res = await crear(nuevoUsuario());
    const viejo = tokenDe(res.body.invitation.url);
    const otra = await api().post(`/api/users/${res.body.data.id}/invitation`).set(auth(adminToken));
    expect(otra.status).toBe(201);
    expect((await check(viejo)).status).toBe(400);
    expect((await accept(tokenDe(otra.body.invitation.url), 'MiClaveNueva123')).status).toBe(200);
    // Ya activó su cuenta: no se puede generar otro enlace
    expect((await api().post(`/api/users/${res.body.data.id}/invitation`).set(auth(adminToken))).status).toBe(409);
  });

  test('no se puede regenerar la invitación de un usuario de otro colegio', async () => {
    const otroColegio = await createSchool();
    const ajeno = await createUser({ schoolId: otroColegio });
    expect((await api().post(`/api/users/${ajeno.id}/invitation`).set(auth(adminToken))).status).toBe(404);
  });
});

describe('anti-escalada de permisos', () => {
  test('no puede crear un usuario con un rol que tiene más permisos que él', async () => {
    const limitado = await createUser({ schoolId, permissions: ['usuarios.ver', 'usuarios.crear', 'estudiantes.ver'] });
    const token = (await login(limitado)).token;
    const director = await createRole(schoolId, undefined, 'all');
    expect((await crear(nuevoUsuario({ fk_rol: director }), token)).status).toBe(403);
    expect((await crear(nuevoUsuario({ fk_rol: docenteRol }), token)).status).toBe(201);
  });

  test('no puede darle a un rol permisos que no tiene, ni tocar un rol superior', async () => {
    const limitado = await createUser({ schoolId, permissions: ['roles.ver', 'roles.crear', 'roles.editar', 'roles.eliminar', 'cursos.ver'] });
    const token = (await login(limitado)).token;
    const { rows } = await db.query(`SELECT id, codigo FROM permission WHERE codigo IN ('cursos.ver', 'cursos.eliminar')`);
    const id = (c) => rows.find((r) => r.codigo === c).id;

    expect((await api().post('/api/rol').set(auth(token)).send({ name: `r${Date.now()}`, listPermiss: [id('cursos.eliminar')] })).status).toBe(403);
    expect((await api().post('/api/rol').set(auth(token)).send({ name: `r${Date.now()}b`, listPermiss: [id('cursos.ver')] })).status).toBe(201);

    const director = await createRole(schoolId, undefined, 'all');
    expect((await api().put(`/api/rol/${director}`).set(auth(token)).send({ name: 'vaciado', listPermiss: [] })).status).toBe(403);
    expect((await api().delete(`/api/rol/${director}`).set(auth(token))).status).toBe(403);
  });
});
