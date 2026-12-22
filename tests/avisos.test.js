import { api, auth, db, login, createSchool, createPerson, createUser } from './helpers.js';

const one = async (sql, params) => (await db.query(sql, params)).rows[0];
const tokenFor = async (u) => (await login(u)).token;

let S, director, dirToken, docToken, padreToken, otroPadreToken, secretariaToken, secA, secB;

beforeAll(async () => {
  S = await createSchool();
  director = await createUser({ schoolId: S });
  dirToken = await tokenFor(director);

  const nivel = (await one(`INSERT INTO levels (name, fk_school_id) VALUES ('Primaria', $1) RETURNING id`, [S])).id;
  const grado = (await one(`INSERT INTO degrees (name, fk_levels, fk_school_id) VALUES ('2.º grado', $1, $2) RETURNING id`, [nivel, S])).id;
  const per = (await one(`INSERT INTO academic_periods (name, year, status, fk_school_id) VALUES ('2026', 2026, 'Activo', $1) RETURNING id`, [S])).id;
  secA = (await one(`INSERT INTO sections (name, fk_degrees, fk_academic_period_id, capacity, fk_school_id) VALUES ('A', $1, $2, 30, $3) RETURNING id`, [grado, per, S])).id;
  secB = (await one(`INSERT INTO sections (name, fk_degrees, fk_academic_period_id, capacity, fk_school_id) VALUES ('B', $1, $2, 30, $3) RETURNING id`, [grado, per, S])).id;

  // Docente sin permisos de rol que dicta en la sección A
  const docente = await createUser({ schoolId: S, permissions: [] });
  const teacherId = (await one(`INSERT INTO teacher (fk_people_id) VALUES ($1) RETURNING id`, [docente.peopleId])).id;
  const curso = (await one(`INSERT INTO courses (name, fk_school_id) VALUES ('Arte', $1) RETURNING id`, [S])).id;
  await db.query(`INSERT INTO teacher_subjects (teacher_id, course_id, section_id, fk_school_id) VALUES ($1, $2, $3, $4)`, [teacherId, curso, secA, S]);
  docToken = await tokenFor(docente);

  // Apoderado con hijo matriculado en B, y otro apoderado con hijo en A
  const crearPadre = async (seccion) => {
    const u = await createUser({ schoolId: S, permissions: [] });
    const pa = (await one(`INSERT INTO parent (fk_people_id) VALUES ($1) RETURNING id`, [u.peopleId])).id;
    const st = (await one(`INSERT INTO student (fk_people_id) VALUES ($1) RETURNING id`, [await createPerson(S, 'Hijo')])).id;
    await db.query(`INSERT INTO student_parent (fk_parent_id, fk_student_id) VALUES ($1, $2)`, [pa, st]);
    await db.query(`INSERT INTO enrollment (date, status, fk_school_id, fk_student_id, fk_academic_periods, fk_section_id) VALUES ('2026-03-01', 'Activo', $1, $2, $3, $4)`, [S, st, per, seccion]);
    return tokenFor(u);
  };
  padreToken = await crearPadre(secB);
  otroPadreToken = await crearPadre(secA);

  secretariaToken = await tokenFor(await createUser({ schoolId: S, permissions: ['avisos.ver', 'avisos.crear'] }));

  const publicar = (body) => api().post('/api/avisos').set(auth(dirToken)).send(body);
  for (const b of [
    { title: 'Para todos', body: 'Hola a todos', audience: 'todos', important: true },
    { title: 'Reunión de padres', body: 'El viernes', audience: 'apoderados' },
    { title: 'Consejo docente', body: 'El lunes', audience: 'personal' },
    { title: 'Paseo de 2.º A', body: 'Traer lonchera', audience: 'seccion', fk_section_id: secA },
    { title: 'Paseo de 2.º B', body: 'Traer gorra', audience: 'seccion', fk_section_id: secB },
  ]) expect((await publicar(b)).status).toBe(201);
});

const titulos = async (token) => {
  const res = await api().get('/api/avisos/mios').set(auth(token));
  expect(res.status).toBe(200);
  return res.body.data.map((a) => a.title).sort();
};

test('cada persona ve solo los avisos que le tocan', async () => {
  expect(await titulos(padreToken)).toEqual(['Para todos', 'Paseo de 2.º B', 'Reunión de padres']);
  expect(await titulos(otroPadreToken)).toEqual(['Para todos', 'Paseo de 2.º A', 'Reunión de padres']);
  expect(await titulos(docToken)).toEqual(['Consejo docente', 'Para todos', 'Paseo de 2.º A']);
  expect(await titulos(dirToken)).toHaveLength(5);
});

test('los datos del aviso incluyen sección, autor y marca de importante', async () => {
  const res = await api().get('/api/avisos/mios?limit=10').set(auth(padreToken));
  const paseo = res.body.data.find((a) => a.title === 'Paseo de 2.º B');
  expect(paseo).toMatchObject({ audience: 'seccion', section_label: '2.º grado B', important: false, body: 'Traer gorra' });
  expect(paseo.author_name).toBeTruthy();
  expect(res.body.data.find((a) => a.title === 'Para todos').important).toBe(true);
});

test('gestión: la lista completa y crear exigen permisos', async () => {
  expect((await api().get('/api/avisos').set(auth(padreToken))).status).toBe(403);
  expect((await api().post('/api/avisos').set(auth(docToken)).send({ title: 'Hola', body: 'x', audience: 'todos' })).status).toBe(403);
  const res = await api().post('/api/avisos').set(auth(secretariaToken)).send({ title: 'De secretaría', body: 'Pagos', audience: 'todos' });
  expect(res.status).toBe(201);
  // puede crear, pero no editar ni eliminar
  expect((await api().put(`/api/avisos/${res.body.id}`).set(auth(secretariaToken)).send({ title: 'Cambio', body: 'x', audience: 'todos' })).status).toBe(403);
  expect((await api().delete(`/api/avisos/${res.body.id}`).set(auth(secretariaToken))).status).toBe(403);
  expect((await api().get('/api/avisos').set(auth(secretariaToken))).body.data).toHaveLength(6);
});

test('validación: sección obligatoria solo si el destino es una sección', async () => {
  const post = (body) => api().post('/api/avisos').set(auth(dirToken)).send(body);
  let res = await post({ title: 'Sin sección', body: 'x', audience: 'seccion' });
  expect(res.status).toBe(400);
  expect(res.body.error).toBe('Elige la sección del aviso');
  res = await post({ title: 'ab', body: 'x', audience: 'todos' });
  expect(res.body.error).toBe('El título debe tener al menos 3 caracteres');
  res = await post({ title: 'Destino raro', body: 'x', audience: 'alumnos' });
  expect(res.body.error).toBe('Elige a quién va dirigido el aviso');
  // Con destino "todos", la sección que mande el cliente se descarta
  res = await post({ title: 'Ignora sección', body: 'x', audience: 'todos', fk_section_id: secA });
  expect(res.status).toBe(201);
  expect((await one(`SELECT fk_section_id FROM announcements WHERE id = $1`, [res.body.id])).fk_section_id).toBeNull();
});

test('editar y eliminar; otro colegio no ve ni toca los avisos', async () => {
  const { body } = await api().post('/api/avisos').set(auth(dirToken)).send({ title: 'Temporal', body: 'x', audience: 'todos' });
  const otroColegio = await createSchool();
  const ajeno = await tokenFor(await createUser({ schoolId: otroColegio }));
  expect((await titulos(ajeno))).toEqual([]);
  expect((await api().put(`/api/avisos/${body.id}`).set(auth(ajeno)).send({ title: 'Robo', body: 'x', audience: 'todos' })).status).toBe(404);
  expect((await api().delete(`/api/avisos/${body.id}`).set(auth(ajeno))).status).toBe(404);
  // Una sección de otro colegio no se acepta
  const nivelAjeno = (await one(`INSERT INTO levels (name, fk_school_id) VALUES ('X', $1) RETURNING id`, [otroColegio])).id;
  const gradoAjeno = (await one(`INSERT INTO degrees (name, fk_levels, fk_school_id) VALUES ('X', $1, $2) RETURNING id`, [nivelAjeno, otroColegio])).id;
  const secAjena = (await one(`INSERT INTO sections (name, fk_degrees, capacity, fk_school_id) VALUES ('Z', $1, 10, $2) RETURNING id`, [gradoAjeno, otroColegio])).id;
  expect((await api().post('/api/avisos').set(auth(dirToken)).send({ title: 'Ajena', body: 'x', audience: 'seccion', fk_section_id: secAjena })).status).toBe(400);

  const put = await api().put(`/api/avisos/${body.id}`).set(auth(dirToken)).send({ title: 'Editado', body: 'y', audience: 'apoderados', important: true });
  expect(put.status).toBe(200);
  const fila = await one(`SELECT title, audience, important, updated_at FROM announcements WHERE id = $1`, [body.id]);
  expect(fila).toMatchObject({ title: 'Editado', audience: 'apoderados', important: true });
  expect(fila.updated_at).not.toBeNull();
  expect((await api().delete(`/api/avisos/${body.id}`).set(auth(dirToken))).status).toBe(200);
});

test('los roles base nuevos reparten los permisos de avisos', async () => {
  const res = await one(
    `SELECT COUNT(*)::int AS n FROM permission WHERE codigo IN ('avisos.ver','avisos.crear','avisos.editar','avisos.eliminar')`,
  );
  expect(res.n).toBe(4);
  const { ROLE_TEMPLATES } = await import('../utils/roleTemplates.js');
  const de = (name) => ROLE_TEMPLATES.find((t) => t.name === name).includes;
  expect(['avisos.ver', 'avisos.crear', 'avisos.eliminar'].every(de('Administrativo'))).toBe(true);
  expect(de('Docente')('avisos.ver')).toBe(true);
  expect(de('Docente')('avisos.crear')).toBe(false);
  expect(de('Apoderado')('avisos.ver')).toBe(false);
});
