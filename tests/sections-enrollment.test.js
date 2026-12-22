import { jest } from '@jest/globals';
import { api, auth, createPerson, createSchool, createUser, db, login } from './helpers.js';

jest.setTimeout(30000);

// Matrícula por sección: el grado se deduce de la sección; secciones y asignaciones.
let A; let B; let token;
const insert = async (sql, params) => (await db.query(sql, params)).rows[0].id;

beforeAll(async () => {
  A = { id: await createSchool('Colegio Secciones A') };
  B = { id: await createSchool('Colegio Secciones B') };
  A.user = await createUser({ schoolId: A.id });
  token = (await login(A.user)).token;

  A.level = await insert(`INSERT INTO levels (name, fk_school_id) VALUES ('Primaria', $1) RETURNING id`, [A.id]);
  A.degree = await insert(`INSERT INTO degrees (name, fk_levels, fk_school_id) VALUES ('1.er grado', $1, $2) RETURNING id`, [A.level, A.id]);
  A.period = await insert(`INSERT INTO academic_periods (name, year, fk_school_id) VALUES ('2026', 2026, $1) RETURNING id`, [A.id]);
  A.period2 = await insert(`INSERT INTO academic_periods (name, year, fk_school_id) VALUES ('2027', 2027, $1) RETURNING id`, [A.id]);
  A.course = await insert(`INSERT INTO courses (name, fk_school_id) VALUES ('Matemática', $1) RETURNING id`, [A.id]);
  A.student = await insert(`INSERT INTO student (fk_people_id) VALUES ($1) RETURNING id`, [await createPerson(A.id, 'Ana Torres')]);
  A.teacher = await insert(`INSERT INTO teacher (fk_people_id) VALUES ($1) RETURNING id`, [await createPerson(A.id, 'Prof. Ruiz')]);

  B.period = await insert(`INSERT INTO academic_periods (name, year, fk_school_id) VALUES ('2026 B', 2026, $1) RETURNING id`, [B.id]);
  B.section = await insert(`INSERT INTO sections (name, fk_academic_period_id, fk_school_id) VALUES ('B', $1, $2) RETURNING id`, [B.period, B.id]);
});
afterAll(() => db.end());

const createSection = (body) => api().post('/api/sections').set(auth(token))
  .send({ fk_degrees: A.degree, fk_academic_period_id: A.period, capacity: 1, ...body });

const enroll = (body) => api().post('/api/enrollment').set(auth(token))
  .send({ date: '2026-03-01', status: 'Activo', fk_student_id: A.student, fk_academic_periods: A.period, ...body });

describe('Secciones', () => {
  test('se crean y la lista trae grado, nivel y matriculados', async () => {
    const res = await createSection({ name: 'A' });
    expect(res.status).toBe(201);
    A.section = res.body.data.id;
    const list = await api().get(`/api/sections?fk_school_id=${A.id}`).set(auth(token));
    const row = list.body.data.find((s) => s.id === A.section);
    expect(row).toMatchObject({ degree_name: '1.er grado', level_name: 'Primaria', period_name: '2026', enrolled: 0, capacity: 1 });
  });
});

describe('Matrícula con sección', () => {
  test('sin sección se rechaza', async () => {
    const res = await enroll({});
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/sección/i);
  });

  test('una sección de otro colegio se rechaza', async () => {
    const res = await enroll({ fk_section_id: B.section });
    expect(res.status).toBe(400);
  });

  test('una sección de otro periodo se rechaza', async () => {
    const res = await enroll({ fk_section_id: A.section, fk_academic_periods: A.period2 });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/otro periodo/);
  });

  test('con sección válida se crea y la lista trae sección, grado y nivel', async () => {
    const res = await enroll({ fk_section_id: A.section });
    expect(res.status).toBe(201);
    A.enrollment = res.body.data.id;
    const list = await api().get(`/api/enrollment?fk_school_id=${A.id}`).set(auth(token));
    expect(list.body.data.find((e) => e.id === A.enrollment)).toMatchObject({ section_name: 'A', degree_name: '1.er grado', level_name: 'Primaria' });
  });

  test('la capacidad solo avisa: con la sección llena se puede matricular otro', async () => {
    const otro = await insert(`INSERT INTO student (fk_people_id) VALUES ($1) RETURNING id`, [await createPerson(A.id, 'Beto Díaz')]);
    const res = await enroll({ fk_section_id: A.section, fk_student_id: otro });
    expect(res.status).toBe(201);
    const list = await api().get(`/api/sections?fk_school_id=${A.id}`).set(auth(token));
    expect(list.body.data.find((s) => s.id === A.section).enrolled).toBe(2);
  });

  test('el mismo estudiante no se matricula dos veces en el mismo periodo', async () => {
    const res = await enroll({ fk_section_id: A.section });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/ya está matriculado/);
  });

  test('editar una matrícula antigua exige sección', async () => {
    const alumno = await insert(`INSERT INTO student (fk_people_id) VALUES ($1) RETURNING id`, [await createPerson(A.id, 'Carla Rojas')]);
    const vieja = await insert(
      `INSERT INTO enrollment (date, status, fk_school_id, fk_student_id, fk_academic_periods) VALUES ('2026-03-01', 'Activo', $1, $2, $3) RETURNING id`,
      [A.id, alumno, A.period],
    );
    const base = { date: '2026-03-01', status: 'Activo', fk_student_id: alumno, fk_academic_periods: A.period };
    const sin = await api().put(`/api/enrollment/${vieja}`).set(auth(token)).send(base);
    expect(sin.status).toBe(400);
    const con = await api().put(`/api/enrollment/${vieja}`).set(auth(token)).send({ ...base, fk_section_id: A.section });
    expect(con.status).toBe(200);
    expect(con.body.data.fk_section_id).toBe(A.section);
  });
});

describe('Asignaciones', () => {
  const body = () => ({ teacher_id: A.teacher, course_id: A.course, section_id: A.section });

  test('se crean y la lista trae grado y periodo de la sección', async () => {
    const res = await api().post('/api/teachersubjects').set(auth(token)).send(body());
    expect(res.status).toBe(201);
    A.assignment = res.body.data.id;
    const list = await api().get(`/api/teachersubjects?fk_school_id=${A.id}`).set(auth(token));
    expect(list.body.data.find((a) => a.teacher_subject_id === A.assignment))
      .toMatchObject({ teacher_name: 'Prof. Ruiz', course_name: 'Matemática', section_name: 'A', degree_name: '1.er grado', period_name: '2026' });
  });

  test('la misma asignación repetida se rechaza', async () => {
    const res = await api().post('/api/teachersubjects').set(auth(token)).send(body());
    expect(res.status).toBe(409);
  });

  test('editar sin cambios no choca consigo misma', async () => {
    const res = await api().put(`/api/teachersubjects/${A.assignment}`).set(auth(token)).send(body());
    expect(res.status).toBe(200);
  });

  test('una sección con asignaciones no se puede borrar (409) y sus matrículas no se pierden', async () => {
    const res = await api().delete(`/api/sections/${A.section}`).set(auth(token));
    expect(res.status).toBe(409);
    await api().delete(`/api/teachersubjects/${A.assignment}`).set(auth(token)).expect(200);
    await api().delete(`/api/sections/${A.section}`).set(auth(token)).expect(200);
    const { rows } = await db.query('SELECT fk_section_id FROM enrollment WHERE id = $1', [A.enrollment]);
    expect(rows[0].fk_section_id).toBeNull();
  });
});
