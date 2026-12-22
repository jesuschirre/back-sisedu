import { api, auth, db, login, createSchool, createPerson, createUser } from './helpers.js';

const one = async (sql, params) => (await db.query(sql, params)).rows[0];
let S, token, p2025, p2026, otroColegioPeriodo;

beforeAll(async () => {
  S = await createSchool();
  token = (await login(await createUser({ schoolId: S }))).token;
  p2025 = (await one(`INSERT INTO academic_periods (name, year, status, start_date, end_date, fk_school_id) VALUES ('Año 2025', 2025, 'Cerrado', '2025-03-01', '2025-12-15', $1) RETURNING id`, [S])).id;
  p2026 = (await one(`INSERT INTO academic_periods (name, year, status, fk_school_id) VALUES ('Año 2026', 2026, 'Activo', $1) RETURNING id`, [S])).id;
  const otro = await createSchool();
  otroColegioPeriodo = (await one(`INSERT INTO academic_periods (name, year, fk_school_id) VALUES ('Ajeno', 2026, $1) RETURNING id`, [otro])).id;

  const nivel = (await one(`INSERT INTO levels (name, fk_school_id) VALUES ('Primaria', $1) RETURNING id`, [S])).id;
  const grado = (await one(`INSERT INTO degrees (name, fk_levels, fk_school_id) VALUES ('1.er grado', $1, $2) RETURNING id`, [nivel, S])).id;
  const sec25 = (await one(`INSERT INTO sections (name, fk_degrees, fk_academic_period_id, capacity, fk_school_id) VALUES ('A', $1, $2, 30, $3) RETURNING id`, [grado, p2025, S])).id;
  const sec26 = (await one(`INSERT INTO sections (name, fk_degrees, fk_academic_period_id, capacity, fk_school_id) VALUES ('B', $1, $2, 30, $3) RETURNING id`, [grado, p2026, S])).id;
  const docente = (await one(`INSERT INTO teacher (fk_people_id) VALUES ($1) RETURNING id`, [await createPerson(S, 'Doc')])).id;
  const curso = (await one(`INSERT INTO courses (name, fk_school_id) VALUES ('Arte', $1) RETURNING id`, [S])).id;
  await db.query(`INSERT INTO teacher_subjects (teacher_id, course_id, section_id, fk_school_id) VALUES ($1, $2, $3, $5), ($1, $2, $4, $5)`, [docente, curso, sec25, sec26, S]);
  const alumno = (await one(`INSERT INTO student (fk_people_id) VALUES ($1) RETURNING id`, [await createPerson(S, 'Alumno')])).id;
  await db.query(`INSERT INTO enrollment (date, status, fk_school_id, fk_student_id, fk_academic_periods, fk_section_id) VALUES ('2025-03-01', 'retirado', $1, $2, $3, $4), ('2026-03-01', 'activo', $1, $2, $5, $6)`, [S, alumno, p2025, sec25, p2026, sec26]);
  await db.query(`INSERT INTO calificaciones (fk_student_id, fk_course_id, nota, tipo_evaluacion, fk_school_id, fk_academic_periods) VALUES ($1, $2, 14, '1', $3, $4), ($1, $2, 16, '1', $3, $5), ($1, $2, 17, '1', $3, $5)`, [alumno, curso, S, p2025, p2026]);
  // 2025: dentro de sus fechas (marzo-dic). 2026 sin fechas: vale todo el año calendario
  await db.query(`INSERT INTO asistencias (fk_student_id, date, status, fk_school_id) VALUES ($1, '2025-04-01', 'presente', $2), ($1, '2025-01-10', 'falta', $2), ($1, '2026-04-01', 'tarde', $2)`, [alumno, S]);
});

const lista = async (ruta, period) => {
  const res = await api().get(`/api/${ruta}`).query(period === undefined ? {} : { period }).set(auth(token));
  expect(res.status).toBe(200);
  return res.body.data;
};

test('sin filtro devuelve todos los años, como antes', async () => {
  expect(await lista('enrollment')).toHaveLength(2);
  expect(await lista('sections')).toHaveLength(2);
  expect(await lista('teachersubjects')).toHaveLength(2);
  expect(await lista('grades')).toHaveLength(3);
  expect(await lista('attendance')).toHaveLength(3);
});

test('con ?period= solo ese año académico', async () => {
  expect((await lista('enrollment', p2026)).map((e) => e.status)).toEqual(['activo']);
  expect((await lista('sections', p2025)).map((s) => s.name)).toEqual(['A']);
  expect((await lista('teachersubjects', p2026)).map((t) => t.section_name)).toEqual(['B']);
  expect((await lista('grades', p2026)).map((g) => Number(g.nota)).sort()).toEqual([16, 17]);
  expect((await lista('attendance', p2025)).map((a) => a.status)).toEqual(['presente']);
  expect((await lista('attendance', p2026)).map((a) => a.status)).toEqual(['tarde']);
});

test('«todos» equivale a sin filtro; valor inválido, 400; año de otro colegio, vacío', async () => {
  expect(await lista('grades', 'todos')).toHaveLength(3);
  const res = await api().get('/api/grades?period=abc').set(auth(token));
  expect(res.status).toBe(400);
  expect(res.body.error).toBe('El año académico no es válido');
  expect(await lista('enrollment', otroColegioPeriodo)).toHaveLength(0);
  expect(await lista('attendance', otroColegioPeriodo)).toHaveLength(0);
});

test('opciones de años: solo los del colegio, para cualquier usuario del colegio', async () => {
  const sinPermisos = (await login(await createUser({ schoolId: S, permissions: [] }))).token;
  const res = await api().get('/api/periodos-opciones').set(auth(sinPermisos));
  expect(res.status).toBe(200);
  expect(res.body.data.map((p) => p.name)).toEqual(['Año 2026', 'Año 2025']);
  expect(res.body.data[0]).toEqual({ id: p2026, name: 'Año 2026', year: 2026, status: 'Activo' });
  expect((await api().get('/api/periodos-opciones')).status).toBe(401);
});
