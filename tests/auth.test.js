import { jest } from '@jest/globals';
import bcrypt from 'bcrypt';
import {
  api, auth, createSchool, createUser, db, DEFAULT_PASSWORD, login, newIp, refreshCookieFrom, sleep,
} from './helpers.js';

jest.setTimeout(30000);

let schoolId;
beforeAll(async () => {
  schoolId = await createSchool();
});
afterAll(() => db.end());

const GENERIC = /Credenciales inválidas/;

describe('POST /api/auth/login', () => {
  test('correo inexistente y contraseña incorrecta dan el mismo error genérico', async () => {
    const user = await createUser({ schoolId });
    const ip = newIp();
    const a = await api().post('/api/auth/login').set('X-Forwarded-For', ip)
      .send({ email: 'nadie@example.com', password: 'x' });
    const b = await api().post('/api/auth/login').set('X-Forwarded-For', ip)
      .send({ email: user.email, password: 'incorrecta' });

    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(a.body.error).toMatch(GENERIC);
    expect(b.body.error).toBe(a.body.error);
  });

  test('datos con formato inválido → 400', async () => {
    const res = await api().post('/api/auth/login').set('X-Forwarded-For', newIp())
      .send({ email: 'no-es-correo', password: '' });
    expect(res.status).toBe(400);
  });

  test('login correcto: access token con user_id y school_id, cookie segura y sin hash', async () => {
    const user = await createUser({ schoolId });
    const { res, token, cookie } = await login({ email: `  ${user.email.toUpperCase()} `, password: user.password });

    expect(res.status).toBe(200);
    expect(cookie).toBeDefined();
    const setCookie = res.headers['set-cookie'].join(';');
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/SameSite=Strict/);
    expect(setCookie).toMatch(/Path=\/api\/auth/);
    expect(JSON.stringify(res.body)).not.toMatch(/password_hash/);

    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));
    expect(payload.sub).toBe(String(user.id));
    expect(payload.school_id).toBe(schoolId);
    expect(payload.exp - payload.iat).toBe(15 * 60);
  });

  test('re-hash transparente: un hash antiguo (cost 10) pasa a cost 12', async () => {
    const user = await createUser({ schoolId, cost: 10 });
    await login(user);
    const { rows } = await db.query('SELECT password_hash FROM users WHERE id = $1', [user.id]);
    expect(bcrypt.getRounds(rows[0].password_hash)).toBe(12);
  });

  test('usuario inactivo o colegio inactivo no pueden entrar (mismo error genérico)', async () => {
    const inactive = await createUser({ schoolId, state: 'inactivo' });
    expect((await login(inactive)).res.status).toBe(401);

    const otherSchool = await createSchool();
    const user = await createUser({ schoolId: otherSchool });
    await db.query(`UPDATE school SET status = 'inactivo' WHERE id = $1`, [otherSchool]);
    const { res } = await login(user);
    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(GENERIC);
  });

  test('5 intentos fallidos bloquean la cuenta aunque luego la contraseña sea correcta', async () => {
    const user = await createUser({ schoolId });
    const ip = newIp();
    for (let i = 0; i < 5; i++) {
      await login({ email: user.email, password: `mala${i}` }, ip);
    }
    const { rows } = await db.query('SELECT locked_until > NOW() AS locked FROM users WHERE id = $1', [user.id]);
    expect(rows[0].locked).toBe(true);

    const { res } = await login(user, newIp());
    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(GENERIC);
  });

  test('rate limit: la petición 11 desde la misma IP en 15 min → 429', async () => {
    const ip = newIp();
    const statuses = [];
    for (let i = 0; i < 11; i++) {
      const r = await api().post('/api/auth/login').set('X-Forwarded-For', ip)
        .send({ email: 'nadie@example.com', password: 'x' });
      statuses.push(r.status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses[10]).toBe(429);
  });

  test('auditoría: registra éxitos y fallos sin guardar la contraseña', async () => {
    const user = await createUser({ schoolId });
    await login({ email: user.email, password: 'MiClaveSecretaMala' });
    await login(user);
    const { rows } = await db.query(
      `SELECT event, success, metadata::text AS metadata FROM auth_audit_log WHERE fk_user_id = $1 ORDER BY id`,
      [user.id],
    );
    expect(rows.map((r) => r.event)).toEqual(['login_failed', 'login_success']);
    expect(JSON.stringify(rows)).not.toMatch(/MiClaveSecretaMala|ClaveSegura/);
  });
});

describe('POST /api/auth/refresh', () => {
  test('rota el refresh token: el nuevo funciona y se entrega otro distinto', async () => {
    const user = await createUser({ schoolId });
    const { cookie } = await login(user);

    const r1 = await api().post('/api/auth/refresh').set('Cookie', cookie);
    expect(r1.status).toBe(200);
    expect(r1.body.accessToken).toBeDefined();
    const cookie2 = refreshCookieFrom(r1);
    expect(cookie2).toBeDefined();
    expect(cookie2).not.toBe(cookie);

    const r2 = await api().post('/api/auth/refresh').set('Cookie', cookie2);
    expect(r2.status).toBe(200);
  });

  test('reusar un token ya rotado (posible robo) revoca toda la sesión', async () => {
    const user = await createUser({ schoolId });
    const { cookie } = await login(user);
    const r1 = await api().post('/api/auth/refresh').set('Cookie', cookie);
    const cookie2 = refreshCookieFrom(r1);

    // Simula que el reuso ocurre pasado el margen de carrera entre pestañas
    await db.query(
      `UPDATE refresh_tokens SET revoked_at = NOW() - interval '1 minute' WHERE fk_user_id = $1 AND replaced_by_id IS NOT NULL`,
      [user.id],
    );

    expect((await api().post('/api/auth/refresh').set('Cookie', cookie)).status).toBe(401);
    expect((await api().post('/api/auth/refresh').set('Cookie', cookie2)).status).toBe(401);

    const { rows } = await db.query(
      `SELECT count(*)::int AS n FROM auth_audit_log WHERE fk_user_id = $1 AND event = 'refresh_token_reuse'`,
      [user.id],
    );
    expect(rows[0].n).toBe(1);
  });

  test('sin cookie o con cookie inventada → 401', async () => {
    expect((await api().post('/api/auth/refresh')).status).toBe(401);
    expect((await api().post('/api/auth/refresh').set('Cookie', 'rt=inventado')).status).toBe(401);
  });

  test('en la BD solo se guarda el hash del refresh token', async () => {
    const user = await createUser({ schoolId });
    const { cookie } = await login(user);
    const raw = cookie.slice(3);
    const { rows } = await db.query('SELECT token_hash FROM refresh_tokens WHERE fk_user_id = $1', [user.id]);
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).not.toBe(raw);
    expect(rows[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('POST /api/auth/logout', () => {
  test('revoca la sesión: el refresh token deja de servir', async () => {
    const user = await createUser({ schoolId });
    const { cookie } = await login(user);

    const out = await api().post('/api/auth/logout').set('Cookie', cookie);
    expect(out.status).toBe(200);
    expect(out.headers['set-cookie'].join(';')).toMatch(/rt=;/);

    expect((await api().post('/api/auth/refresh').set('Cookie', cookie)).status).toBe(401);
  });
});

describe('GET /api/auth/me y access token', () => {
  test('con token → 200; sin token o token manipulado → 401', async () => {
    const user = await createUser({ schoolId });
    const { token } = await login(user);
    expect((await api().get('/api/auth/me').set(auth(token))).status).toBe(200);
    expect((await api().get('/api/auth/me')).status).toBe(401);
    expect((await api().get('/api/auth/me').set(auth(`${token}x`))).status).toBe(401);
  });

  test('restablecer la contraseña invalida el access token y los refresh tokens', async () => {
    const admin = await createUser({ schoolId });
    const target = await createUser({ schoolId, permissions: [] });
    const { token: adminToken } = await login(admin);
    const { token, cookie } = await login(target);

    const gen = await api().post(`/api/users/${target.id}/password-reset`).set(auth(adminToken));
    expect(gen.status).toBe(201);
    const resetToken = new URL(gen.body.reset.url).hash.replace('#token=', '');
    const upd = await api().post('/api/auth/password-reset').set('X-Forwarded-For', newIp())
      .send({ token: resetToken, password: 'OtraClaveSegura456' });
    expect(upd.status).toBe(200);

    expect((await api().get('/api/auth/me').set(auth(token))).status).toBe(401);
    expect((await api().post('/api/auth/refresh').set('Cookie', cookie)).status).toBe(401);
    expect((await login({ email: target.email, password: DEFAULT_PASSWORD })).res.status).toBe(401);
    expect((await login({ email: target.email, password: 'OtraClaveSegura456' })).res.status).toBe(200);
  });
});
