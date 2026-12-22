import {
  api, auth, createSchool, createUser, db, DEFAULT_PASSWORD, login, newIp, refreshCookieFrom,
} from './helpers.js';

let schoolId;
beforeAll(async () => { schoolId = await createSchool(); });
afterAll(() => db.end());

const datos = (extra = {}) => ({
  name: 'Profe Ana', dni: String(10000000 + Math.floor(Math.random() * 89999999)), username: `ana${Date.now()}${Math.random().toString(36).slice(2, 6)}`,
  ...extra,
});

const putMe = (token, body) => api().put('/api/auth/me').set(auth(token)).set('X-Forwarded-For', newIp()).send(body);

describe('PUT /api/auth/me', () => {
  test('un usuario sin ningún permiso puede editar sus propios datos', async () => {
    const user = await createUser({ schoolId, permissions: [] });
    const { token } = await login(user);
    const res = await putMe(token, datos({ email: user.email, address: 'Calle 1' }));
    expect(res.status).toBe(200);
    expect(res.body.person.name).toBe('Profe Ana');
    expect(res.body.person.address).toBe('Calle 1');
  });

  test('no acepta rol, estado ni colegio', async () => {
    const user = await createUser({ schoolId });
    const { token } = await login(user);
    for (const extra of [{ state: 'inactivo' }, { fk_rol: 1 }, { fk_school_id: 999 }]) {
      const res = await putMe(token, datos({ email: user.email, ...extra }));
      expect(res.status).toBe(400);
    }
    const { rows } = await db.query('SELECT state FROM users WHERE id = $1', [user.id]);
    expect(rows[0].state).toBe('activo');
  });

  test('cambiar el correo exige la contraseña actual', async () => {
    const user = await createUser({ schoolId });
    const { token } = await login(user);
    const nuevo = `nuevo${Date.now()}@example.com`;
    expect((await putMe(token, datos({ email: nuevo }))).status).toBe(400);
    expect((await putMe(token, datos({ email: nuevo, currentPassword: 'incorrecta' }))).status).toBe(400);
    const ok = await putMe(token, datos({ email: nuevo, currentPassword: DEFAULT_PASSWORD }));
    expect(ok.status).toBe(200);
    expect((await login({ email: nuevo, password: DEFAULT_PASSWORD })).res.status).toBe(200);
  });

  test('cambiar la contraseña cierra las otras sesiones y mantiene la actual', async () => {
    const user = await createUser({ schoolId });
    const otra = await login(user);
    const actual = await login(user);

    const sinActual = await putMe(actual.token, datos({ email: user.email, newPassword: 'OtraClave456' }));
    expect(sinActual.status).toBe(400);

    const res = await putMe(actual.token, datos({
      email: user.email, currentPassword: DEFAULT_PASSWORD, newPassword: 'OtraClave456',
    }));
    expect(res.status).toBe(200);
    expect(res.body.accessToken).toBeTruthy();
    expect(refreshCookieFrom(res)).toBeTruthy();

    // La otra sesión queda cerrada (access y refresh)
    expect((await api().get('/api/auth/me').set(auth(otra.token))).status).toBe(401);
    expect((await api().post('/api/auth/refresh').set('Cookie', otra.cookie)).status).toBe(401);
    // El token anterior de esta sesión también; el nuevo funciona
    expect((await api().get('/api/auth/me').set(auth(actual.token))).status).toBe(401);
    expect((await api().get('/api/auth/me').set(auth(res.body.accessToken))).status).toBe(200);

    expect((await login({ email: user.email, password: DEFAULT_PASSWORD })).res.status).toBe(401);
    expect((await login({ email: user.email, password: 'OtraClave456' })).res.status).toBe(200);

    const { rows } = await db.query(
      `SELECT event FROM auth_audit_log WHERE fk_user_id = $1 AND event = 'password_change' AND success`,
      [user.id],
    );
    expect(rows).toHaveLength(1);
  });

  test('rechaza una contraseña nueva de menos de 8 caracteres', async () => {
    const user = await createUser({ schoolId });
    const { token } = await login(user);
    const res = await putMe(token, datos({ email: user.email, currentPassword: DEFAULT_PASSWORD, newPassword: 'corta' }));
    expect(res.status).toBe(400);
  });

  test('un DNI o usuario ya usado da 409', async () => {
    const a = await createUser({ schoolId });
    const b = await createUser({ schoolId });
    const { rows } = await db.query('SELECT username FROM users WHERE id = $1', [b.id]);
    const { token } = await login(a);
    expect((await putMe(token, datos({ email: a.email, username: rows[0].username }))).status).toBe(409);
  });
});

describe('autogestión bloqueada en /api/users', () => {
  test('no puede editarse a sí mismo por /api/users/:id ni borrarse', async () => {
    const user = await createUser({ schoolId }); // con todos los permisos
    const { token } = await login(user);
    const upd = await api().put(`/api/users/${user.id}`).set(auth(token))
      .send({ name: 'x', dni: '12345678', username: 'xyz', state: 'activo' });
    expect(upd.status).toBe(403);
    expect((await api().delete(`/api/users/${user.peopleId}`).set(auth(token))).status).toBe(403);
  });
});
