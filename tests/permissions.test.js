import {
  api, assignRole, auth, createRole, createSchool, createUser, db, login, newIp, setExtraPermission,
} from './helpers.js';

const DOCENTE = [
  'usuarios.ver', 'roles.ver', 'estudiantes.ver', 'profesores.ver', 'apoderados.ver', 'personal.ver',
  'niveles.ver', 'grados.ver', 'cursos.ver', 'periodos.ver', 'secciones.ver', 'asignaciones.ver',
  'matriculas.ver', 'calificaciones.ver', 'asistencias.ver', 'colegio.ver',
  'calificaciones.crear', 'calificaciones.editar', 'calificaciones.eliminar',
  'asistencias.crear', 'asistencias.editar', 'asistencias.eliminar',
];

let schoolId;
const tokenFor = async (user) => (await login(user)).token;

beforeAll(async () => {
  schoolId = await createSchool();
});

afterAll(() => db.end());

describe('catálogo', () => {
  test('existe el catálogo completo y el permiso antiguo 2121 ya no', async () => {
    const { rows } = await db.query('SELECT codigo FROM permission');
    const codes = rows.map((r) => r.codigo);
    expect(codes).toEqual(expect.arrayContaining(['usuarios.crear', 'estudiantes.eliminar', 'colegio.editar', 'avisos.crear', 'pagos.eliminar', 'cobros.crear']));
    expect(codes.filter((c) => /^[a-z]+\.(ver|crear|editar|eliminar)$/.test(c))).toHaveLength(74); // 62 del catálogo inicial + 4 de avisos + 8 de pagos y cobros
    expect(codes).not.toContain('2121');
  });
});

describe('permisos por rol', () => {
  test('sin permisos no puede leer ni modificar nada', async () => {
    const token = await tokenFor(await createUser({ schoolId, permissions: [] }));
    for (const path of ['/api/students', '/api/grades', '/api/users', '/api/rol', '/api/schools']) {
      const res = await api().get(path).set(auth(token));
      expect([path, res.status]).toEqual([path, 403]);
    }
    expect((await api().post('/api/students').set(auth(token)).send({})).status).toBe(403);
  });

  test('docente: ve todo, gestiona calificaciones y asistencias, no toca estudiantes', async () => {
    const token = await tokenFor(await createUser({ schoolId, permissions: DOCENTE }));

    expect((await api().get('/api/students').set(auth(token))).status).toBe(200);
    expect((await api().get('/api/grades').set(auth(token))).status).toBe(200);

    expect((await api().post('/api/students').set(auth(token)).send({})).status).toBe(403);
    expect((await api().put('/api/students/1').set(auth(token)).send({})).status).toBe(403);
    expect((await api().delete('/api/students/1').set(auth(token))).status).toBe(403);
    expect((await api().post('/api/rol').set(auth(token)).send({})).status).toBe(403);

    // Pasa el control de permisos (luego falla la validación, pero no es 403)
    expect((await api().post('/api/grades').set(auth(token)).send({})).status).not.toBe(403);
    expect((await api().post('/api/attendance').set(auth(token)).send({})).status).not.toBe(403);
  });

  test('cada acción se controla por separado (ver no implica eliminar)', async () => {
    const token = await tokenFor(await createUser({ schoolId, permissions: ['niveles.ver', 'niveles.crear'] }));
    expect((await api().get('/api/level').set(auth(token))).status).toBe(200);
    const created = await api().post('/api/level').set(auth(token)).send({ name: 'Primaria' });
    expect(created.status).toBe(201);
    const id = created.body.data?.id ?? created.body.id;
    expect((await api().put(`/api/level/${id}`).set(auth(token)).send({ name: 'X' })).status).toBe(403);
    expect((await api().delete(`/api/level/${id}`).set(auth(token))).status).toBe(403);
  });

  test('un rol de otro colegio no da permisos', async () => {
    const otherSchool = await createSchool();
    const user = await createUser({ schoolId, permissions: [] });
    await assignRole(user.id, await createRole(otherSchool, undefined, 'all'), otherSchool);
    const token = await tokenFor(user);
    expect((await api().get('/api/students').set(auth(token))).status).toBe(403);
  });

  test('los cambios de permisos se aplican sin volver a iniciar sesión', async () => {
    const user = await createUser({ schoolId, permissions: [] });
    const token = await tokenFor(user);
    expect((await api().get('/api/courses').set(auth(token))).status).toBe(403);
    await db.query(
      `INSERT INTO rol_permission (fk_rol_id, fk_permission_id, fk_school_id)
       SELECT $1, id, $2 FROM permission WHERE codigo = 'cursos.ver'`,
      [user.rolId, schoolId],
    );
    expect((await api().get('/api/courses').set(auth(token))).status).toBe(200);
  });
});

describe('permisos extra por usuario', () => {
  test('"conceder" añade un permiso que el rol no tiene', async () => {
    const user = await createUser({ schoolId, permissions: [] });
    await setExtraPermission(user.id, 'estudiantes.ver', 'conceder', schoolId);
    const token = await tokenFor(user);
    expect((await api().get('/api/students').set(auth(token))).status).toBe(200);
    expect((await api().get('/api/teachers').set(auth(token))).status).toBe(403);
  });

  test('"denegar" gana sobre el rol', async () => {
    const user = await createUser({ schoolId }); // rol con todos los permisos
    await setExtraPermission(user.id, 'estudiantes.ver', 'denegar', schoolId);
    const token = await tokenFor(user);
    expect((await api().get('/api/students').set(auth(token))).status).toBe(403);
    expect((await api().get('/api/teachers').set(auth(token))).status).toBe(200);
  });
});

describe('respuesta de login y /me', () => {
  test('incluye la lista de permisos efectivos', async () => {
    const user = await createUser({ schoolId, permissions: ['cursos.ver', 'cursos.crear'] });
    await setExtraPermission(user.id, 'cursos.crear', 'denegar', schoolId);
    const { res, token } = await login(user);
    expect(res.body.permissions).toEqual(['cursos.ver']);
    const me = await api().get('/api/auth/me').set(auth(token));
    expect(me.body.permissions).toEqual(['cursos.ver']);
  });

  test('el superadmin recibe todo el catálogo y pasa cualquier control', async () => {
    const superadmin = await createUser({ isSuperadmin: true });
    const { res, token } = await login(superadmin);
    expect(res.body.permissions.length).toBeGreaterThanOrEqual(62);
    expect((await api().get('/api/schools').set(auth(token))).status).toBe(200);
  });
});

describe('roles', () => {
  test('rechaza ids de permiso inexistentes o mal formados', async () => {
    const token = await tokenFor(await createUser({ schoolId }));
    const bad = await api().post('/api/rol').set(auth(token)).send({ name: 'r1', listPermiss: [99999999] });
    expect(bad.status).toBe(400);
    const malformed = await api().post('/api/rol').set(auth(token)).send({ name: 'r2', listPermiss: ['x'] });
    expect(malformed.status).toBe(400);
  });
});

describe('alta de colegio', () => {
  test('el director invitado queda con todos los permisos', async () => {
    const superadmin = await createUser({ isSuperadmin: true });
    const saToken = await tokenFor(superadmin);
    const suffix = Date.now();
    const email = `director${suffix}@example.com`;
    const reg = await api().post('/api/platform/schools').set(auth(saToken)).send({
      name: 'Directora', dni: `8${String(suffix).slice(-7)}`, email, username: `dir${suffix}`,
      nameSchool: 'Colegio Nuevo', slugSchool: `nuevo-${suffix}`,
      contactEmailSchool: `contacto${suffix}@example.com`, channel: 'copy_link',
    });
    expect(reg.status).toBe(201);

    const token = new URL(reg.body.invitation.url).hash.replace('#token=', '');
    const accepted = await api().post('/api/auth/invitation/accept').set('X-Forwarded-For', newIp())
      .send({ token, password: 'ClaveSegura123' });
    expect(accepted.status).toBe(200);

    const { res, token: access } = await login({ email, password: 'ClaveSegura123' });
    expect(res.status).toBe(200);
    expect(res.body.permissions.length).toBeGreaterThanOrEqual(62);
    expect((await api().get('/api/students').set(auth(access))).status).toBe(200);

    const { rows } = await db.query(
      `SELECT r.name FROM user_rol ur JOIN rol r ON r.id = ur.fk_rol_id WHERE ur.fk_user_id = $1`,
      [res.body.user.id],
    );
    expect(rows.map((r) => r.name)).toEqual(['Director']);
  });
});
