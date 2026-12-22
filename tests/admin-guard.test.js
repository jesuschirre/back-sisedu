import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { api, auth, db, login, createSchool, createRole, createUser, assignRole } from './helpers.js';

const run = promisify(execFile);
const tokenFor = async (user) => (await login(user)).token;

const permissionIds = async (codigos) => {
  const { rows } = await db.query(`SELECT id FROM permission WHERE codigo = ANY($1::text[]) ORDER BY id`, [codigos]);
  return rows.map((r) => r.id);
};
const allPermissionIds = async () => (await db.query(`SELECT id FROM permission ORDER BY id`)).rows.map((r) => r.id);

// Rol de sistema (administrador) en un colegio, con todo el catálogo
const createSystemRole = async (schoolId) => {
  const rolId = await createRole(schoolId, 'Director', 'all');
  await db.query(`UPDATE rol SET is_system = true WHERE id = $1`, [rolId]);
  return rolId;
};

// Usuario administrador: se le cambia su rol propio por el de sistema
const makeAdmin = async (user, systemRolId) => {
  await db.query(`DELETE FROM user_rol WHERE fk_user_id = $1`, [user.id]);
  await assignRole(user.id, systemRolId, user.schoolId);
};

const restoreAdmin = (...args) =>
  run(process.execPath, ['scripts/restore-admin.js', ...args], { env: process.env })
    .then((r) => ({ code: 0, out: r.stdout + r.stderr }))
    .catch((e) => ({ code: e.code, out: `${e.stdout}${e.stderr}` }));

describe('rol de sistema (administrador del colegio)', () => {
  test('no se puede editar ni eliminar, ni siquiera el superadmin', async () => {
    const S = await createSchool();
    const sys = await createSystemRole(S);
    const admin = await createUser({ schoolId: S });
    await makeAdmin(admin, sys);
    const token = await tokenFor(admin);

    const editar = await api().put(`/api/rol/${sys}`).set(auth(token))
      .send({ name: 'Director', description: 'x', listPermiss: await allPermissionIds() });
    expect(editar.status).toBe(403);
    expect(editar.body.error).toMatch(/administrador del colegio no se puede editar ni eliminar/);
    expect((await api().delete(`/api/rol/${sys}`).set(auth(token))).status).toBe(403);

    const saToken = await tokenFor(await createUser({ isSuperadmin: true }));
    expect((await api().delete(`/api/platform/schools/${S}/roles/${sys}`).set(auth(saToken))).status).toBe(403);
  });

  test('quien lo tiene recibe todo el catálogo aunque al rol le falte algún permiso', async () => {
    const S = await createSchool();
    const sys = await createSystemRole(S);
    await db.query(
      `DELETE FROM rol_permission WHERE fk_rol_id = $1 AND fk_permission_id = (SELECT id FROM permission WHERE codigo = 'colegio.editar')`,
      [sys],
    );
    const admin = await createUser({ schoolId: S });
    await makeAdmin(admin, sys);
    const { res } = await login(admin);
    expect(res.body.permissions).toContain('colegio.editar');
    expect(res.body.permissions.length).toBe((await allPermissionIds()).length);
  });

  test('la lista de roles indica cuál es el de sistema', async () => {
    const S = await createSchool();
    const sys = await createSystemRole(S);
    const user = await createUser({ schoolId: S });
    const res = await api().get('/api/rol').set(auth(await tokenFor(user)));
    expect(res.body.data.find((r) => r.id === sys).is_system).toBe(true);
    expect(res.body.data.find((r) => r.id === user.rolId).is_system).toBe(false);
  });

  test('un colegio nuevo desde el panel tiene el Director como rol de sistema', async () => {
    const saToken = await tokenFor(await createUser({ isSuperadmin: true }));
    const s = `${Date.now()}`;
    const res = await api().post('/api/platform/schools').set(auth(saToken)).send({
      nameSchool: `Colegio Sistema ${s}`, slugSchool: `sistema-${s}`, contactEmailSchool: `c${s}@example.com`,
      name: 'Admin', dni: s.slice(-8), email: `admin${s}@example.com`, username: `admin${s}`, channel: 'copy_link',
    });
    expect(res.status).toBe(201);
    const { rows } = await db.query(`SELECT name FROM rol WHERE fk_school_id = $1 AND is_system`, [res.body.school.id]);
    expect(rows.map((r) => r.name)).toEqual(['Director']);
  });
});

describe('permisos críticos propios', () => {
  test('no puede quitarse permisos críticos a través de su propio rol', async () => {
    const S = await createSchool();
    const user = await createUser({ schoolId: S }); // su rol tiene todo el catálogo
    const token = await tokenFor(user);
    const todos = await allPermissionIds();
    const [usuariosCrear] = await permissionIds(['usuarios.crear']);

    const res = await api().put(`/api/rol/${user.rolId}`).set(auth(token))
      .send({ name: 'mi-rol', listPermiss: todos.filter((id) => id !== usuariosCrear) });
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/permisos críticos/);

    const { rows } = await db.query(`SELECT 1 FROM rol_permission WHERE fk_rol_id = $1 AND fk_permission_id = $2`, [user.rolId, usuariosCrear]);
    expect(rows.length).toBe(1);
  });

  test('sí puede quitar a su rol un permiso no crítico', async () => {
    const S = await createSchool();
    const user = await createUser({ schoolId: S });
    const [estudiantesVer] = await permissionIds(['estudiantes.ver']);
    const res = await api().put(`/api/rol/${user.rolId}`).set(auth(await tokenFor(user)))
      .send({ name: 'mi-rol', listPermiss: (await allPermissionIds()).filter((id) => id !== estudiantesVer) });
    expect(res.status).toBe(200);
  });

  test('otro usuario sí puede quitar permisos críticos a un rol que no es el suyo', async () => {
    const S = await createSchool();
    const actor = await createUser({ schoolId: S });
    const otroRol = await createRole(S, 'secretaria', ['usuarios.ver', 'usuarios.crear', 'estudiantes.ver']);
    const res = await api().put(`/api/rol/${otroRol}`).set(auth(await tokenFor(actor)))
      .send({ name: 'secretaria', listPermiss: await permissionIds(['estudiantes.ver']) });
    expect(res.status).toBe(200);
  });

  test('no puede eliminar su propio rol', async () => {
    const S = await createSchool();
    const user = await createUser({ schoolId: S });
    const res = await api().delete(`/api/rol/${user.rolId}`).set(auth(await tokenFor(user)));
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('No puedes eliminar tu propio rol');
  });
});

describe('siempre al menos un administrador activo', () => {
  let S;
  let sys;
  let admin;
  let gestor; // tiene todos los permisos con un rol normal: puede gestionar al admin
  let gestorToken;

  const editarAdmin = (cambios) => api().put(`/api/users/${admin.id}`).set(auth(gestorToken)).send({
    name: 'Admin', dni: String(admin.id).padStart(8, '3'), username: `adm${admin.id}`, state: 'activo', ...cambios,
  });

  beforeEach(async () => {
    S = await createSchool();
    sys = await createSystemRole(S);
    admin = await createUser({ schoolId: S });
    await makeAdmin(admin, sys);
    gestor = await createUser({ schoolId: S });
    gestorToken = await tokenFor(gestor);
  });

  test('no se puede desactivar ni bloquear al último administrador', async () => {
    for (const state of ['inactivo', 'bloqueado']) {
      const res = await editarAdmin({ state });
      expect(res.status).toBe(409);
      expect(res.body.error).toMatch(/al menos un administrador activo/);
    }
  });

  test('no se le puede cambiar el rol de administrador si es el último', async () => {
    const res = await editarAdmin({ fk_rol: gestor.rolId });
    expect(res.status).toBe(409);
  });

  test('no se puede eliminar al último administrador', async () => {
    const res = await api().delete(`/api/users/${admin.peopleId}`).set(auth(gestorToken));
    expect(res.status).toBe(409);
    const { rowCount } = await db.query(`SELECT 1 FROM users WHERE id = $1`, [admin.id]);
    expect(rowCount).toBe(1);
  });

  test('con otro administrador activo, sí se puede', async () => {
    const otro = await createUser({ schoolId: S });
    await makeAdmin(otro, sys);
    expect((await editarAdmin({ state: 'inactivo' })).status).toBe(200);
  });

  test('un administrador inactivo no cuenta como el que queda', async () => {
    const otro = await createUser({ schoolId: S, state: 'inactivo' });
    await makeAdmin(otro, sys);
    expect((await editarAdmin({ state: 'inactivo' })).status).toBe(409);
  });

  test('la regla también aplica al superadmin desde el panel', async () => {
    const saToken = await tokenFor(await createUser({ isSuperadmin: true }));
    const res = await api().delete(`/api/platform/schools/${S}/users/${admin.peopleId}`).set(auth(saToken));
    expect(res.status).toBe(409);
  });

  test('editar otros datos del último administrador sigue permitido', async () => {
    expect((await editarAdmin({ name: 'Admin Renombrado' })).status).toBe(200);
  });
});

describe('npm run restore-admin', () => {
  test('devuelve todos los permisos de administrador a un usuario bloqueado', async () => {
    const S = await createSchool();
    const sys = await createSystemRole(S);
    // Rol de sistema dañado (le falta un permiso) y usuario con un rol sin permisos críticos, inactivo y bloqueado
    await db.query(
      `DELETE FROM rol_permission WHERE fk_rol_id = $1 AND fk_permission_id = (SELECT id FROM permission WHERE codigo = 'roles.editar')`,
      [sys],
    );
    const user = await createUser({ schoolId: S, permissions: ['estudiantes.ver'], state: 'inactivo' });
    await db.query(`UPDATE users SET failed_login_attempts = 5, locked_until = NOW() + interval '1 hour' WHERE id = $1`, [user.id]);
    await db.query(
      `INSERT INTO extra_user_permission (fk_user_id, fk_permission_id, tipo, fk_school_id)
       SELECT $1, id, 'denegar', $2 FROM permission WHERE codigo = 'usuarios.ver'`,
      [user.id, S],
    );

    const r = await restoreAdmin(`--user=${user.email.toUpperCase()}`);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/vuelve a ser administrador/);

    const { rows: roles } = await db.query(`SELECT fk_rol_id FROM user_rol WHERE fk_user_id = $1`, [user.id]);
    expect(roles.map((x) => x.fk_rol_id)).toEqual([sys]);
    const { rows: [n] } = await db.query(`SELECT COUNT(*)::int AS n FROM rol_permission WHERE fk_rol_id = $1`, [sys]);
    expect(n.n).toBe((await allPermissionIds()).length);

    const { res } = await login(user);
    expect(res.status).toBe(200);
    expect(res.body.permissions).toEqual(expect.arrayContaining(['roles.editar', 'usuarios.ver', 'colegio.editar']));

    const { rows: audit } = await db.query(`SELECT 1 FROM auth_audit_log WHERE fk_user_id = $1 AND event = 'admin_restored'`, [user.id]);
    expect(audit.length).toBe(1);
  });

  test('si el colegio no tiene rol de sistema, convierte su "director" o crea uno', async () => {
    const S = await createSchool();
    const director = await createRole(S, 'director', []);
    const user = await createUser({ schoolId: S, permissions: [] });
    expect((await restoreAdmin(`--user=${user.email}`)).code).toBe(0);
    const { rows } = await db.query(`SELECT id FROM rol WHERE fk_school_id = $1 AND is_system`, [S]);
    expect(rows.map((x) => x.id)).toEqual([director]);

    const S2 = await createSchool();
    const user2 = await createUser({ schoolId: S2, permissions: [] });
    expect((await restoreAdmin(`--user=${user2.email}`)).code).toBe(0);
    const { rows: r2 } = await db.query(`SELECT name FROM rol WHERE fk_school_id = $1 AND is_system`, [S2]);
    expect(r2.map((x) => x.name)).toEqual(['Director']);
  });

  test('errores claros en español', async () => {
    const sinArg = await restoreAdmin();
    expect(sinArg.code).toBe(1);
    expect(sinArg.out).toMatch(/Indica el correo del usuario/);

    const noExiste = await restoreAdmin('--user=nadie-existe@example.com');
    expect(noExiste.code).toBe(1);
    expect(noExiste.out).toMatch(/No existe ningún usuario/);
  });
});
