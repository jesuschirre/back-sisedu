import { api, auth, db, login, newIp, createSchool, createPerson, createUser } from './helpers.js';

const tokenFor = async (user) => (await login(user)).token;
const one = async (sql, params) => (await db.query(sql, params)).rows[0];

let S;
let director; // todos los permisos
let padreUser; // usuario del apoderado
let padreToken;
let parentId;
let hijo; // student id vinculado
let ajeno; // student id NO vinculado
let periodo;
let periodoViejo;

const crearAlumno = async (schoolId, nombre) => {
  const personId = await createPerson(schoolId, nombre);
  return (await one(`INSERT INTO student (fk_people_id) VALUES ($1) RETURNING id`, [personId])).id;
};

beforeAll(async () => {
  S = await createSchool();
  director = await createUser({ schoolId: S });

  // Apoderado con cuenta (sin permisos de rol) y su hijo
  padreUser = await createUser({ schoolId: S, permissions: [] });
  parentId = (await one(`INSERT INTO parent (fk_people_id, occupation) VALUES ($1, 'Ingeniera') RETURNING id`, [padreUser.peopleId])).id;
  hijo = await crearAlumno(S, 'Ana Hijo');
  ajeno = await crearAlumno(S, 'Bruno Ajeno');
  await db.query(`INSERT INTO student_parent (fk_parent_id, fk_student_id) VALUES ($1, $2)`, [parentId, hijo]);

  // Estructura: nivel, grado, periodos, tutor, sección, curso
  const nivel = (await one(`INSERT INTO levels (name, fk_school_id) VALUES ('Primaria', $1) RETURNING id`, [S])).id;
  const grado = (await one(`INSERT INTO degrees (name, fk_levels, fk_school_id) VALUES ('3.er grado', $1, $2) RETURNING id`, [nivel, S])).id;
  periodo = (await one(`INSERT INTO academic_periods (name, year, status, fk_school_id) VALUES ('Año 2026', 2026, 'Activo', $1) RETURNING id`, [S])).id;
  periodoViejo = (await one(`INSERT INTO academic_periods (name, year, status, fk_school_id) VALUES ('Año 2025', 2025, 'Cerrado', $1) RETURNING id`, [S])).id;
  const tutorPerson = await createPerson(S, 'Tutora Rosa');
  const tutor = (await one(`INSERT INTO teacher (fk_people_id, specialty) VALUES ($1, 'Lengua') RETURNING id`, [tutorPerson])).id;
  const seccion = (await one(
    `INSERT INTO sections (name, fk_degrees, fk_academic_period_id, capacity, fk_tutor_id, fk_school_id) VALUES ('B', $1, $2, 30, $3, $4) RETURNING id`,
    [grado, periodo, tutor, S],
  )).id;
  await db.query(
    `INSERT INTO enrollment (date, status, fk_school_id, fk_student_id, fk_academic_periods, fk_section_id) VALUES ('2025-03-01', 'retirado', $1, $2, $3, NULL),
                                                                                                              ('2026-03-01', 'activo', $1, $2, $4, $5)`,
    [S, hijo, periodoViejo, periodo, seccion],
  );

  const mate = (await one(`INSERT INTO courses (name, fk_school_id) VALUES ('Matemática', $1) RETURNING id`, [S])).id;
  const comu = (await one(`INSERT INTO courses (name, fk_school_id) VALUES ('Comunicación', $1) RETURNING id`, [S])).id;
  const bim1 = (await one(
    `INSERT INTO periodos_evaluacion (tipo, start_date, end_date, fk_academic_period_id, fk_school_id) VALUES ('bimestre', '2026-03-01', '2026-05-15', $1, $2) RETURNING id`,
    [periodo, S],
  )).id;
  await db.query(
    `INSERT INTO calificaciones (fk_student_id, fk_course_id, fk_periodo_evaluacion, nota, tipo_evaluacion, fk_school_id, fk_academic_periods) VALUES
       ($1, $2, $4, 15, '1', $5, $6), ($1, $2, $4, 12, '2', $5, $6), ($1, $3, NULL, 9, '1', $5, $6),
       ($1, $2, NULL, 20, '1', $5, $7), ($8, $2, NULL, 18, '1', $5, $6)`,
    [hijo, mate, comu, bim1, S, periodo, periodoViejo, ajeno],
  );

  await db.query(
    `INSERT INTO asistencias (fk_student_id, date, status, fk_school_id) VALUES
       ($1, '2026-04-01', 'presente', $2), ($1, '2026-04-02', 'falta', $2), ($1, '2026-04-02', 'justificado', $2),
       ($1, '2026-04-03', 'tarde', $2), ($1, '2026-05-01', 'falta', $2), ($3, '2026-04-01', 'falta', $2)`,
    [hijo, S, ajeno],
  );

  padreToken = await tokenFor(padreUser);
});

describe('inicio del apoderado', () => {
  test('la sesión indica que es apoderado', async () => {
    const me = await api().get('/api/auth/me').set(auth(padreToken));
    expect(me.body.person.parent_id).toBe(parentId);
  });

  test('quien no es apoderado recibe 403', async () => {
    const res = await api().get('/api/apoderado/hijos').set(auth(await tokenFor(director)));
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('Esta sección es solo para apoderados');
  });

  test('ve solo a sus hijos, con su matrícula vigente', async () => {
    const res = await api().get('/api/apoderado/hijos').set(auth(padreToken));
    expect(res.status).toBe(200);
    expect(res.body.hijos.map((h) => h.student_id)).toEqual([hijo]);
    expect(res.body.hijos[0]).toMatchObject({
      name: 'Ana Hijo', enrollment_status: 'activo', period_name: 'Año 2026', section_name: 'B',
      degree_name: '3.er grado', level_name: 'Primaria', tutor_name: 'Tutora Rosa',
    });
  });

  test('notas por curso del periodo vigente, con promedio', async () => {
    const res = await api().get(`/api/apoderado/hijos/${hijo}/notas`).set(auth(padreToken));
    expect(res.status).toBe(200);
    expect(res.body.period.name).toBe('Año 2026');
    const mate = res.body.cursos.find((c) => c.course_name === 'Matemática');
    expect(mate.promedio).toBe(13.5);
    expect(mate.notas.map((n) => n.nota)).toEqual([15, 12]); // la de 2025 no entra
    expect(mate.notas[0].periodo).toBe('Bimestre 1');
    expect(res.body.cursos.find((c) => c.course_name === 'Comunicación').promedio).toBe(9);
  });

  test('notas de otro periodo con ?period=', async () => {
    const res = await api().get(`/api/apoderado/hijos/${hijo}/notas?period=${periodoViejo}`).set(auth(padreToken));
    expect(res.body.cursos).toEqual([expect.objectContaining({ course_name: 'Matemática', promedio: 20 })]);
    expect((await api().get(`/api/apoderado/hijos/${hijo}/notas?period=abc`).set(auth(padreToken))).status).toBe(400);
  });

  test('asistencia del mes con resumen; un día repetido vale el último registro', async () => {
    const res = await api().get(`/api/apoderado/hijos/${hijo}/asistencia?mes=2026-04`).set(auth(padreToken));
    expect(res.status).toBe(200);
    expect(res.body.dias).toEqual([
      { date: '2026-04-01', status: 'presente' },
      { date: '2026-04-02', status: 'justificado' },
      { date: '2026-04-03', status: 'tarde' },
    ]);
    expect(res.body.resumen).toEqual({ presente: 1, tarde: 1, falta: 0, justificado: 1 });
    expect((await api().get(`/api/apoderado/hijos/${hijo}/asistencia?mes=2026-13`).set(auth(padreToken))).status).toBe(400);
  });

  test('no puede ver datos de un estudiante que no es su hijo', async () => {
    for (const ruta of ['notas', 'asistencia']) {
      const res = await api().get(`/api/apoderado/hijos/${ajeno}/${ruta}`).set(auth(padreToken));
      expect(res.status).toBe(403);
      expect(res.body.error).toBe('Este estudiante no está vinculado a tu cuenta');
    }
    const otroColegio = await crearAlumno(await createSchool(), 'Otro');
    expect((await api().get(`/api/apoderado/hijos/${otroColegio}/notas`).set(auth(padreToken))).status).toBe(403);
  });

  test('sin permisos de rol no accede a las pantallas del colegio', async () => {
    expect((await api().get('/api/students').set(auth(padreToken))).status).toBe(403);
    expect((await api().get('/api/grades').set(auth(padreToken))).status).toBe(403);
  });
});

describe('crear la cuenta del apoderado («Invitar»)', () => {
  let directorToken;
  const nuevoApoderado = async ({ email = null, phone = null, conHijo = true } = {}) => {
    const s = String(Date.now()).slice(-7) + String(Math.floor(Math.random() * 9));
    const person = (await one(
      `INSERT INTO people (name, dni, email, phone, fk_school_id) VALUES ('Mamá Prueba', $1, $2, $3, $4) RETURNING id`,
      [s.slice(-8), email, phone, S],
    )).id;
    const parent = (await one(`INSERT INTO parent (fk_people_id) VALUES ($1) RETURNING id`, [person])).id;
    if (conHijo) await db.query(`INSERT INTO student_parent (fk_parent_id, fk_student_id) VALUES ($1, $2)`, [parent, hijo]);
    return parent;
  };

  beforeAll(async () => {
    directorToken = await tokenFor(director);
  });

  test('crea el usuario pendiente con el rol Apoderado y devuelve la invitación', async () => {
    const email = `mama${Date.now()}@example.com`;
    const parent = await nuevoApoderado({ email });
    const res = await api().post(`/api/parents/${parent}/account`).set(auth(directorToken)).send({ channel: 'copy_link' });
    expect(res.status).toBe(201);
    expect(res.body.invitation.url).toMatch(/\/invitacion#token=/);

    const u = await one(
      `SELECT u.password_hash, u.email, r.name AS rol FROM users u JOIN user_rol ur ON ur.fk_user_id = u.id JOIN rol r ON r.id = ur.fk_rol_id WHERE u.id = $1`,
      [res.body.data.user_id],
    );
    expect(u).toMatchObject({ password_hash: null, email, rol: 'Apoderado' });

    // Acepta la invitación, entra y ve a su hijo
    const token = new URL(res.body.invitation.url).hash.replace('#token=', '');
    const ok = await api().post('/api/auth/invitation/accept').set('X-Forwarded-For', newIp()).send({ token, password: 'ClaveMama2026' });
    expect(ok.status).toBe(200);
    const sesion = await login({ email, password: 'ClaveMama2026' });
    expect(sesion.res.body.person.parent_id).toBe(parent);
    const hijos = await api().get('/api/apoderado/hijos').set(auth(sesion.token));
    expect(hijos.body.hijos.map((h) => h.student_id)).toEqual([hijo]);
  });

  test('la lista de apoderados indica si ya tiene cuenta', async () => {
    const parent = await nuevoApoderado({ email: `lista${Date.now()}@example.com` });
    await api().post(`/api/parents/${parent}/account`).set(auth(directorToken)).send({ channel: 'copy_link' });
    const res = await api().get('/api/parents').set(auth(directorToken));
    const fila = res.body.data.find((p) => p.parent_id === parent);
    expect(fila.user_id).toBeTruthy();
    expect(fila.account_pending).toBe(true);
  });

  test('una segunda vez responde 409', async () => {
    const parent = await nuevoApoderado({ email: `dos${Date.now()}@example.com` });
    await api().post(`/api/parents/${parent}/account`).set(auth(directorToken)).send({ channel: 'copy_link' });
    const res = await api().post(`/api/parents/${parent}/account`).set(auth(directorToken)).send({ channel: 'copy_link' });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/ya tiene cuenta/);
  });

  test('sin correo en la ficha lo pide; con WhatsApp pide el celular', async () => {
    const parent = await nuevoApoderado();
    const sinCorreo = await api().post(`/api/parents/${parent}/account`).set(auth(directorToken)).send({ channel: 'copy_link' });
    expect(sinCorreo.status).toBe(400);
    expect(sinCorreo.body.error).toMatch(/correo/);

    const sinCel = await api().post(`/api/parents/${parent}/account`).set(auth(directorToken))
      .send({ channel: 'whatsapp', email: `wa${Date.now()}@example.com` });
    expect(sinCel.status).toBe(400);

    const ok = await api().post(`/api/parents/${parent}/account`).set(auth(directorToken))
      .send({ channel: 'whatsapp', email: `wa2${Date.now()}@example.com`, phone: '987654321' });
    expect(ok.status).toBe(201);
    expect(ok.body.invitation.whatsapp_url).toMatch(/wa\.me\/51987654321/);
  });

  test('exige usuarios.crear y no sirve para apoderados de otro colegio', async () => {
    const parent = await nuevoApoderado({ email: `perm${Date.now()}@example.com` });
    const sinUsuarios = await createUser({ schoolId: S, permissions: ['apoderados.ver', 'apoderados.crear'] });
    const res = await api().post(`/api/parents/${parent}/account`).set(auth(await tokenFor(sinUsuarios))).send({ channel: 'copy_link' });
    expect(res.status).toBe(403);

    const otro = await createUser({ schoolId: await createSchool() });
    const ajenoRes = await api().post(`/api/parents/${parent}/account`).set(auth(await tokenFor(otro))).send({ channel: 'copy_link' });
    expect(ajenoRes.status).toBe(404);
  });
});

describe('libreta de notas', () => {
  test('el apoderado ve la libreta de su hijo en el periodo vigente', async () => {
    const res = await api().get(`/api/apoderado/hijos/${hijo}/libreta`).set(auth(padreToken));
    expect(res.status).toBe(200);
    expect(res.body.student).toMatchObject({ id: hijo, name: 'Ana Hijo' });
    expect(res.body.period).toMatchObject({ id: periodo, name: 'Año 2026' });
    expect(res.body.periodos.map((p) => p.id)).toEqual([periodo, periodoViejo]);
    expect(res.body.matricula).toMatchObject({ degree_name: '3.er grado', section_name: 'B', tutor_name: 'Tutora Rosa' });
    expect(res.body.evaluaciones.map((e) => e.label)).toEqual(['Bimestre 1', 'Sin bimestre']);
    expect(res.body.cursos).toEqual([
      { course_id: expect.any(Number), course_name: 'Comunicación', por_evaluacion: [null, 9], promedio: 9 },
      { course_id: expect.any(Number), course_name: 'Matemática', por_evaluacion: [13.5, null], promedio: 13.5 },
    ]);
    expect(res.body.promedio_general).toBe(11.3);
    // 04-02 tiene dos registros: vale el último (justificado)
    expect(res.body.asistencia).toEqual({ presente: 1, tarde: 1, falta: 1, justificado: 1, total: 4, porcentaje: 66.7 });
  });

  test('puede pedir un periodo anterior', async () => {
    const res = await api().get(`/api/apoderado/hijos/${hijo}/libreta?period=${periodoViejo}`).set(auth(padreToken));
    expect(res.status).toBe(200);
    expect(res.body.cursos.map((c) => [c.course_name, c.promedio])).toEqual([['Matemática', 20]]);
    expect(res.body.matricula).toMatchObject({ status: 'retirado', section_name: null });
  });

  test('no ve la libreta de un estudiante que no es su hijo', async () => {
    const res = await api().get(`/api/apoderado/hijos/${ajeno}/libreta`).set(auth(padreToken));
    expect(res.status).toBe(403);
  });

  test('periodo inválido o sin datos del estudiante', async () => {
    expect((await api().get(`/api/apoderado/hijos/${hijo}/libreta?period=abc`).set(auth(padreToken))).status).toBe(400);
    const otro = (await one(`INSERT INTO academic_periods (name, year, fk_school_id) VALUES ('Vacío', 2024, $1) RETURNING id`, [S])).id;
    const res = await api().get(`/api/apoderado/hijos/${hijo}/libreta?period=${otro}`).set(auth(padreToken));
    expect(res.status).toBe(404);
  });

  test('el personal con calificaciones.ver ve la libreta de cualquier estudiante del colegio', async () => {
    const res = await api().get(`/api/libreta/${ajeno}`).set(auth(await tokenFor(director)));
    expect(res.status).toBe(200);
    expect(res.body.cursos.map((c) => [c.course_name, c.promedio])).toEqual([['Matemática', 18]]);
  });

  test('sin calificaciones.ver, 403; y otro colegio no la ve', async () => {
    expect((await api().get(`/api/libreta/${hijo}`).set(auth(padreToken))).status).toBe(403);
    const otroColegio = await createSchool();
    const otroDirector = await createUser({ schoolId: otroColegio });
    const res = await api().get(`/api/libreta/${hijo}`).set(auth(await tokenFor(otroDirector)));
    expect(res.status).toBe(404);
  });
});
