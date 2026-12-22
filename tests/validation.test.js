import {
  api, auth, createSchool, createUser, db, login, newIp,
} from './helpers.js';
import { passwordProblem } from '../utils/passwordPolicy.js';

let schoolId;
let token;
let user;

beforeAll(async () => {
  schoolId = await createSchool();
  user = await createUser({ schoolId }); // todos los permisos
  token = (await login(user)).token;
});
afterAll(() => db.end());

let n = 0;
const dniNuevo = () => { n += 1; return `5${String(Date.now() % 1e6).padStart(6, '0')}${n % 10}`; };
const post = (path, body) => api().post(path).set(auth(token)).send(body);

describe('política de contraseñas', () => {
  test.each([
    ['corta1', 'al menos 8'],
    ['password123', 'común'],
    ['12345678', 'común'],
    ['Contraseña123', 'común'],
    ['aaaaaaaa', 'común'],
    ['zzzzzzzzzz', 'repetido'],
    ['x'.repeat(129), 'como máximo'],
  ])('rechaza "%s"', (password, motivo) => {
    expect(passwordProblem(password)).toContain(motivo);
  });

  test('acepta una contraseña razonable', () => {
    expect(passwordProblem('Patio-Verde-2031')).toBe('');
  });

  test('Configuración rechaza una contraseña nueva común', async () => {
    const res = await api().put('/api/auth/me').set(auth(token)).send({
      name: 'Persona', dni: '12345678', email: user.email, username: `u${user.id}xx`,
      currentPassword: user.password, newPassword: 'password123',
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/común/);
  });

  test('restablecer rechaza una contraseña común y el enlace sigue sirviendo', async () => {
    const target = await createUser({ schoolId, permissions: [] });
    const gen = await api().post(`/api/users/${target.id}/password-reset`).set(auth(token));
    const resetToken = new URL(gen.body.reset.url).hash.replace('#token=', '');
    const send = (password) => api().post('/api/auth/password-reset').set('X-Forwarded-For', newIp())
      .send({ token: resetToken, password });
    const mala = await send('qwerty123');
    expect(mala.status).toBe(400);
    expect(mala.body.error).toMatch(/común/);
    expect((await send('Patio-Verde-2031')).status).toBe(200);
  });
});

describe('validación de entradas', () => {
  test('un id que no es número responde 400, no 500', async () => {
    for (const path of ['/api/students/abc', '/api/users/1;DROP', '/api/grades/-1', '/api/courses/99999999999']) {
      const res = await api().delete(path).set(auth(token));
      expect(res.status).toBe(400);
    }
  });

  test('campos obligatorios y formatos', async () => {
    const sinNombre = await post('/api/students', { dni: dniNuevo() });
    expect(sinNombre.status).toBe(400);
    expect(sinNombre.body.error).toMatch(/nombre/i);

    const dniMalo = await post('/api/students', { name: 'Ana', dni: '12ab5678' });
    expect(dniMalo.status).toBe(400);
    expect(dniMalo.body.error).toMatch(/DNI/);

    const correoMalo = await post('/api/students', { name: 'Ana', dni: dniNuevo(), email: 'no-es-correo' });
    expect(correoMalo.status).toBe(400);

    const estadoMalo = await post('/api/students', { name: 'Ana', dni: dniNuevo(), state: 'expulsado' });
    expect(estadoMalo.status).toBe(400);
    expect(estadoMalo.body.error).toMatch(/activo/);

    const fechaMala = await post('/api/students', { name: 'Ana', dni: dniNuevo(), start_date: '31/12/2026' });
    expect(fechaMala.status).toBe(400);
  });

  test('textos demasiado largos se rechazan antes de llegar a la base', async () => {
    const res = await post('/api/courses', { name: 'x'.repeat(151) });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/150/);
  });

  test('tipos incorrectos: un objeto donde va un texto', async () => {
    const res = await post('/api/level', { name: { $ne: '' } });
    expect(res.status).toBe(400);
  });

  test('acepta lo que envía el frontend: números como texto, "" en opcionales, espacios', async () => {
    const dni = dniNuevo();
    const res = await post('/api/students', {
      name: '  Ana Pérez  ', dni, email: '', address: '', start_date: '2026-03-01', state: 'activo',
    });
    expect(res.status).toBe(201);
    const { rows } = await db.query(
      `SELECT p.name, p.email, p.address FROM people p WHERE p.dni = $1`, [dni],
    );
    expect(rows[0]).toEqual({ name: 'Ana Pérez', email: null, address: null });

    const level = await post('/api/level', { name: 'Primaria' });
    expect(level.status).toBe(201);
    const levelId = level.body.data?.id ?? level.body.id;
    const degree = await post('/api/degrees', { name: '1.º', fk_levels: String(levelId) });
    expect(degree.status).toBe(201);
  });

  test('una nota fuera de 0-20 se rechaza', async () => {
    const res = await post('/api/grades', {
      fk_student_id: 1, fk_course_id: 1, fk_academic_periods: 1, nota: 25, tipo_evaluacion: 1,
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/0 y 20/);
  });

  test('los campos que la ruta no usa se descartan (el colegio lo fija el servidor)', async () => {
    const otro = await createSchool();
    const res = await post('/api/courses', { name: 'Arte', fk_school_id: otro, extra: 'ignorado' });
    expect(res.status).toBe(201);
    const { rows } = await db.query(`SELECT fk_school_id FROM courses WHERE name = 'Arte' AND fk_school_id IN ($1, $2)`, [schoolId, otro]);
    expect(rows.every((r) => r.fk_school_id === schoolId)).toBe(true);
  });
});
