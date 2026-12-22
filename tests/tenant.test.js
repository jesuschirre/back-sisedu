import { jest } from '@jest/globals';
import {
  api, auth, createPerson, createRole, createSchool, createUser, db, login,
} from './helpers.js';

jest.setTimeout(30000);

// Dos colegios: A (el del usuario que ataca) y B (la víctima)
let A; let B; let tokenA; let tokenSuper;

const insert = async (sql, params) => (await db.query(sql, params)).rows[0].id;

beforeAll(async () => {
  A = { id: await createSchool('Colegio A') };
  B = { id: await createSchool('Colegio B') };

  A.user = await createUser({ schoolId: A.id });
  B.user = await createUser({ schoolId: B.id });
  A.rol = await createRole(A.id, 'director');
  B.rol = await createRole(B.id, 'director'); // mismo nombre en otro colegio: debe estar permitido

  // Datos del colegio B
  B.level = await insert(`INSERT INTO levels (name, fk_school_id) VALUES ('Primaria B', $1) RETURNING id`, [B.id]);
  B.course = await insert(`INSERT INTO courses (name, fk_school_id) VALUES ('Matemática B', $1) RETURNING id`, [B.id]);
  B.period = await insert(`INSERT INTO academic_periods (name, year, fk_school_id) VALUES ('2026 B', 2026, $1) RETURNING id`, [B.id]);
  B.studentPeople = await createPerson(B.id, 'Alumno de B');
  B.student = await insert(`INSERT INTO student (fk_people_id) VALUES ($1) RETURNING id`, [B.studentPeople]);
  B.grade = await insert(
    `INSERT INTO calificaciones (fk_student_id, fk_course_id, fk_academic_periods, nota, tipo_evaluacion, fk_school_id)
     VALUES ($1, $2, $3, 18, 'examen', $4) RETURNING id`,
    [B.student, B.course, B.period, B.id],
  );

  // Datos propios de A, para comprobar que A sí puede trabajar con lo suyo
  A.course = await insert(`INSERT INTO courses (name, fk_school_id) VALUES ('Matemática A', $1) RETURNING id`, [A.id]);
  A.period = await insert(`INSERT INTO academic_periods (name, year, fk_school_id) VALUES ('2026 A', 2026, $1) RETURNING id`, [A.id]);
  A.studentPeople = await createPerson(A.id, 'Alumno de A');
  A.student = await insert(`INSERT INTO student (fk_people_id) VALUES ($1) RETURNING id`, [A.studentPeople]);

  tokenA = (await login(A.user)).token;
  const superadmin = await createUser({ isSuperadmin: true });
  tokenSuper = (await login(superadmin)).token;
});
afterAll(() => db.end());

describe('autenticación obligatoria', () => {
  test.each([
    ['get', '/api/students'], ['get', '/api/grades'], ['get', '/api/users'], ['get', '/api/schools'],
    ['post', '/api/level'], ['delete', '/api/courses/1'], ['get', '/api/permission'],
  ])('%s %s sin token → 401', async (method, url) => {
    expect((await api()[method](url)).status).toBe(401);
  });
});

describe('aislamiento entre colegios', () => {
  test('pedir el colegio B por parámetro devuelve solo datos de A', async () => {
    const students = await api().get(`/api/students?idSchool=${B.id}`).set(auth(tokenA));
    expect(students.status).toBe(200);
    const names = students.body.data.map((s) => s.name);
    expect(names).toContain('Alumno de A');
    expect(names).not.toContain('Alumno de B');

    const grades = await api().get(`/api/grades?fk_school_id=${B.id}`).set(auth(tokenA));
    expect(grades.body.data.find((g) => g.id === B.grade)).toBeUndefined();
  });

  test('no puede editar ni borrar registros de B (404) y B queda intacto', async () => {
    expect((await api().put(`/api/level/${B.level}`).set(auth(tokenA)).send({ name: 'hackeado' })).status).toBe(404);
    expect((await api().delete(`/api/courses/${B.course}`).set(auth(tokenA))).status).toBe(404);
    expect((await api().delete(`/api/grades/${B.grade}`).set(auth(tokenA))).status).toBe(404);
    expect((await api().delete(`/api/students/${B.studentPeople}`).set(auth(tokenA))).status).toBe(404);
    expect((await api().put(`/api/rol/${B.rol}`).set(auth(tokenA)).send({ name: 'x', listPermiss: [] })).status).toBe(404);

    const { rows } = await db.query(
      `SELECT (SELECT name FROM levels WHERE id = $1) AS level,
              (SELECT count(*)::int FROM courses WHERE id = $2) AS course,
              (SELECT count(*)::int FROM calificaciones WHERE id = $3) AS grade,
              (SELECT count(*)::int FROM people WHERE id = $4) AS person`,
      [B.level, B.course, B.grade, B.studentPeople],
    );
    expect(rows[0]).toEqual({ level: 'Primaria B', course: 1, grade: 1, person: 1 });
  });

  test('no puede ver usuarios de B por id', async () => {
    expect((await api().get(`/api/users/${B.user.peopleId}`).set(auth(tokenA))).status).toBe(404);
  });

  test('al crear, el colegio enviado por el cliente se ignora y se usa el del token', async () => {
    const res = await api().post('/api/level').set(auth(tokenA)).send({ name: 'Nivel creado', fk_school_id: B.id });
    expect(res.status).toBe(201);
    expect(res.body.data.fk_school_id).toBe(A.id);
  });

  test('no puede enlazar datos de B (estudiante, curso o rol) desde A → 400', async () => {
    const grade = await api().post('/api/grades').set(auth(tokenA)).send({
      fk_student_id: B.student, fk_course_id: A.course, fk_academic_periods: A.period,
      nota: 20, tipo_evaluacion: 'examen',
    });
    expect(grade.status).toBe(400);

    const user = await api().post('/api/users').set(auth(tokenA)).send({
      name: 'Intruso', dni: '12345678', username: 'intruso', password: 'ClaveSegura123', fk_rol: B.rol,
    });
    expect(user.status).toBe(400);
  });

  test('con datos propios sí puede crear', async () => {
    const res = await api().post('/api/grades').set(auth(tokenA)).send({
      fk_student_id: A.student, fk_course_id: A.course, fk_academic_periods: A.period,
      nota: 15, tipo_evaluacion: 'examen',
    });
    expect(res.status).toBe(201);
    expect(res.body.data.fk_school_id).toBe(A.id);
  });
});

describe('colegios y catálogos globales', () => {
  test('un usuario normal solo ve su colegio y no puede editar otro', async () => {
    const list = await api().get('/api/schools').set(auth(tokenA));
    expect(list.body.data.map((s) => s.id)).toEqual([A.id]);
    const upd = await api().put(`/api/schools/${B.id}`).set(auth(tokenA))
      .send({ name: 'x', slug: 'x', email: 'x@x.com', status: 'inactivo' });
    expect(upd.status).toBe(404);
  });

  test('un usuario normal no puede cambiar el estado de su propio colegio', async () => {
    const res = await api().put(`/api/schools/${A.id}`).set(auth(tokenA))
      .send({ name: 'Colegio A', slug: `a-${A.id}`, email: 'a@a.com', status: 'inactivo' });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('activo');
  });

  test('solo el superadmin crea colegios, permisos y módulos', async () => {
    const school = { name: 'Nuevo', slug: `nuevo-${Date.now()}`, email: 'n@n.com' };
    expect((await api().post('/api/schools').set(auth(tokenA)).send(school)).status).toBe(403);
    expect((await api().post('/api/permission').set(auth(tokenA)).send({ name: 'p', codigo: 'p.x' })).status).toBe(403);
    expect((await api().post('/api/module').set(auth(tokenA)).send({ name: 'm' })).status).toBe(403);
    expect((await api().post('/api/schools').set(auth(tokenSuper)).send(school)).status).toBe(201);
  });

  test('el panel de plataforma (alta de colegios) es solo para superadmin', async () => {
    const suffix = Date.now();
    const body = {
      name: 'Director Nuevo', dni: '87654321', email: `dir${suffix}@example.com`, username: `dir${suffix}`,
      nameSchool: 'Colegio Nuevo', slugSchool: `colegio-nuevo-${suffix}`, contactEmailSchool: 'c@c.com',
      channel: 'copy_link',
    };
    expect((await api().post('/api/platform/schools').send(body)).status).toBe(401);
    expect((await api().post('/api/platform/schools').set(auth(tokenA)).send(body)).status).toBe(403);
    expect((await api().get('/api/platform/schools').set(auth(tokenA))).status).toBe(403);
    expect((await api().post('/api/platform/schools').set(auth(tokenSuper)).send(body)).status).toBe(201);
    // La ruta antigua, que pedía la contraseña del director, ya no existe
    expect((await api().post('/api/users/register').set(auth(tokenSuper)).send({ ...body, password: 'ClaveSegura123' })).status).not.toBe(201);
  });

  test('si el colegio se desactiva, sus tokens dejan de servir', async () => {
    const C = await createSchool();
    const user = await createUser({ schoolId: C });
    const { token } = await login(user);
    expect((await api().get('/api/students').set(auth(token))).status).toBe(200);
    await db.query(`UPDATE school SET status = 'inactivo' WHERE id = $1`, [C]);
    expect((await api().get('/api/students').set(auth(token))).status).toBe(401);
  });
});
