import { jest } from '@jest/globals';
import { api, auth, createPerson, createSchool, createUser, db, login } from './helpers.js';

jest.setTimeout(30000);

// Inicio del docente: solo sus secciones y asistencia por sección.
let S; let prof; let otroProf; let admin; let tokenProf; let tokenOtro; let tokenAdmin;
const insert = async (sql, params) => (await db.query(sql, params)).rows[0].id;
const teacherFor = (peopleId) => insert(`INSERT INTO teacher (fk_people_id) VALUES ($1) RETURNING id`, [peopleId]);
const HOY = '2026-05-04';

beforeAll(async () => {
  S = { id: await createSchool('Colegio Docente') };
  prof = await createUser({ schoolId: S.id, permissions: ['asistencias.ver', 'asistencias.crear'] });
  otroProf = await createUser({ schoolId: S.id, permissions: ['asistencias.ver', 'asistencias.crear'] });
  admin = await createUser({ schoolId: S.id });
  prof.teacher = await teacherFor(prof.peopleId);
  otroProf.teacher = await teacherFor(otroProf.peopleId);

  const level = await insert(`INSERT INTO levels (name, fk_school_id) VALUES ('Primaria', $1) RETURNING id`, [S.id]);
  const degree = await insert(`INSERT INTO degrees (name, fk_levels, fk_school_id) VALUES ('3.er grado', $1, $2) RETURNING id`, [level, S.id]);
  S.period = await insert(`INSERT INTO academic_periods (name, year, fk_school_id) VALUES ('2026', 2026, $1) RETURNING id`, [S.id]);
  S.secA = await insert(`INSERT INTO sections (name, fk_degrees, fk_academic_period_id, fk_school_id) VALUES ('A', $1, $2, $3) RETURNING id`, [degree, S.period, S.id]);
  S.secB = await insert(`INSERT INTO sections (name, fk_degrees, fk_academic_period_id, fk_tutor_id, fk_school_id) VALUES ('B', $1, $2, $3, $4) RETURNING id`, [degree, S.period, prof.teacher, S.id]);
  S.secC = await insert(`INSERT INTO sections (name, fk_degrees, fk_academic_period_id, fk_school_id) VALUES ('C', $1, $2, $3) RETURNING id`, [degree, S.period, S.id]);
  const course = await insert(`INSERT INTO courses (name, fk_school_id) VALUES ('Ciencia', $1) RETURNING id`, [S.id]);
  await db.query(`INSERT INTO teacher_subjects (teacher_id, course_id, section_id, fk_school_id) VALUES ($1, $2, $3, $4)`, [prof.teacher, course, S.secA, S.id]);

  S.alumnos = [];
  for (const [nombre, sec, estado] of [['Ana', S.secA, 'Activo'], ['Beto', S.secA, 'Activo'], ['Ciro', S.secA, 'Retirado'], ['Dora', S.secC, 'Activo']]) {
    const st = await insert(`INSERT INTO student (fk_people_id) VALUES ($1) RETURNING id`, [await createPerson(S.id, nombre)]);
    await db.query(`INSERT INTO enrollment (date, status, fk_school_id, fk_student_id, fk_academic_periods, fk_section_id) VALUES ('2026-03-01', $1, $2, $3, $4, $5)`, [estado, S.id, st, S.period, sec]);
    S.alumnos.push(st);
  }
  [tokenProf, tokenOtro, tokenAdmin] = await Promise.all([prof, otroProf, admin].map(async (u) => (await login(u)).token));
});
afterAll(() => db.end());

test('la sesión indica si la persona es docente', async () => {
  const me = await api().get('/api/auth/me').set(auth(tokenProf));
  expect(me.body.person.teacher_id).toBe(prof.teacher);
  const meAdmin = await api().get('/api/auth/me').set(auth(tokenAdmin));
  expect(meAdmin.body.person.teacher_id).toBeNull();
});

test('quien no es docente no entra', async () => {
  const res = await api().get('/api/docente/inicio').set(auth(tokenAdmin));
  expect(res.status).toBe(403);
});

test('el inicio trae sus cursos y su tutoría, no las demás secciones', async () => {
  const res = await api().get('/api/docente/inicio').set(auth(tokenProf));
  expect(res.status).toBe(200);
  const secciones = res.body.clases.map((c) => c.section_id);
  expect(secciones).toEqual(expect.arrayContaining([S.secA, S.secB]));
  expect(secciones).not.toContain(S.secC);
  const a = res.body.clases.find((c) => c.section_id === S.secA);
  expect(a).toMatchObject({ course_name: 'Ciencia', degree_name: '3.er grado', students: 2, is_tutor: false });
  expect(res.body.clases.find((c) => c.section_id === S.secB)).toMatchObject({ course_id: null, is_tutor: true });
});

test('la lista de asistencia solo trae matriculados activos de su sección', async () => {
  const res = await api().get(`/api/docente/secciones/${S.secA}/asistencia?date=${HOY}`).set(auth(tokenProf));
  expect(res.status).toBe(200);
  expect(res.body.students.map((s) => s.name)).toEqual(['Ana', 'Beto']);
  expect(res.body.students.every((s) => s.status === null)).toBe(true);
});

test('otra sección (no suya) se rechaza', async () => {
  expect((await api().get(`/api/docente/secciones/${S.secC}/asistencia?date=${HOY}`).set(auth(tokenProf))).status).toBe(403);
  expect((await api().get(`/api/docente/secciones/${S.secA}/asistencia?date=${HOY}`).set(auth(tokenOtro))).status).toBe(403);
});

test('guardar crea los registros y volver a guardar los corrige sin duplicar', async () => {
  const url = `/api/docente/secciones/${S.secA}/asistencia`;
  const r1 = await api().put(url).set(auth(tokenProf)).send({ date: HOY, registros: [{ fk_student_id: S.alumnos[0], status: 'presente' }, { fk_student_id: S.alumnos[1], status: 'falta' }] });
  expect(r1.status).toBe(200);
  expect(r1.body).toMatchObject({ creados: 2, actualizados: 0 });
  const r2 = await api().put(url).set(auth(tokenProf)).send({ date: HOY, registros: [{ fk_student_id: S.alumnos[1], status: 'justificado' }] });
  expect(r2.body).toMatchObject({ creados: 0, actualizados: 1 });
  const { rows } = await db.query(`SELECT status FROM asistencias WHERE fk_student_id = $1 AND date = $2`, [S.alumnos[1], HOY]);
  expect(rows).toEqual([{ status: 'justificado' }]);
  const lista = await api().get(`${url}?date=${HOY}`).set(auth(tokenProf));
  expect(lista.body.students.map((s) => s.status)).toEqual(['presente', 'justificado']);
});

test('no acepta alumnos que no están en la sección ni estados inválidos', async () => {
  const url = `/api/docente/secciones/${S.secA}/asistencia`;
  const fuera = await api().put(url).set(auth(tokenProf)).send({ date: HOY, registros: [{ fk_student_id: S.alumnos[3], status: 'presente' }] });
  expect(fuera.status).toBe(400);
  const retirado = await api().put(url).set(auth(tokenProf)).send({ date: HOY, registros: [{ fk_student_id: S.alumnos[2], status: 'presente' }] });
  expect(retirado.status).toBe(400);
  const malo = await api().put(url).set(auth(tokenProf)).send({ date: HOY, registros: [{ fk_student_id: S.alumnos[0], status: 'dormido' }] });
  expect(malo.status).toBe(400);
});

test('el tutor puede tomar asistencia de su tutoría aunque no dicte ahí', async () => {
  const res = await api().get(`/api/docente/secciones/${S.secB}/asistencia?date=${HOY}`).set(auth(tokenProf));
  expect(res.status).toBe(200);
});

test('sin el permiso asistencias.crear no puede guardar', async () => {
  const soloVer = await createUser({ schoolId: S.id, permissions: ['asistencias.ver'] });
  const t = await teacherFor(soloVer.peopleId);
  await db.query(`UPDATE sections SET fk_tutor_id = $1 WHERE id = $2`, [t, S.secC]);
  const token = (await login(soloVer)).token;
  const res = await api().put(`/api/docente/secciones/${S.secC}/asistencia`).set(auth(token)).send({ date: HOY, registros: [{ fk_student_id: S.alumnos[3], status: 'presente' }] });
  expect(res.status).toBe(403);
});
