import { api, auth, db, newIp, login, createSchool, createRole, createUser, assignRole, sleep } from './helpers.js';
import { ROLE_TEMPLATES } from '../utils/roleTemplates.js';

const tokenFor = async (user) => (await login(user)).token;
const tokenDe = (url) => new URL(url).hash.replace('#token=', '');

let saToken;
let directorToken; // director de un colegio cualquiera (no superadmin)
let seq = 0;

const nuevoColegio = (extra = {}) => {
  seq += 1;
  const s = `${Date.now()}${seq}`;
  return {
    nameSchool: `Colegio Plataforma ${s}`, slugSchool: `plataforma-${s}`, contactEmailSchool: `c${s}@example.com`,
    name: 'Rosa Directora', dni: String(10_000_000 + Number(s.slice(-7))).slice(-8), email: `rosa${s}@example.com`,
    username: `rosa${s}`, channel: 'copy_link', ...extra,
  };
};

const permisosDeRol = async (schoolId, nombre) => {
  const { rows } = await db.query(
    `SELECT p.codigo FROM rol r JOIN rol_permission rp ON rp.fk_rol_id = r.id JOIN permission p ON p.id = rp.fk_permission_id
      WHERE r.fk_school_id = $1 AND r.name = $2 ORDER BY p.codigo`,
    [schoolId, nombre],
  );
  return rows.map((r) => r.codigo);
};

beforeAll(async () => {
  saToken = await tokenFor(await createUser({ isSuperadmin: true }));
  const otro = await createSchool();
  const rol = await createRole(otro, 'director', 'all');
  const director = await createUser({ schoolId: otro });
  await assignRole(director.id, rol, otro);
  directorToken = await tokenFor(director);
});

describe('alta de colegio desde el panel', () => {
  test('crea el colegio, los 4 roles base y el director pendiente con invitación', async () => {
    const res = await api().post('/api/platform/schools').set(auth(saToken)).send(nuevoColegio());
    expect(res.status).toBe(201);
    expect(res.body.school.status).toBe('activo');
    expect(res.body.school.created_at).toBeTruthy();
    expect(res.body.roles_created.map((r) => r.name)).toEqual(['Director', 'Administrativo', 'Docente', 'Apoderado']);
    expect(res.body.invitation.url).toMatch(/\/invitacion#token=/);
    expect(res.body.invitation.channel).toBe('copy_link');

    const { rows } = await db.query(`SELECT password_hash FROM users WHERE id = $1`, [res.body.director.user_id]);
    expect(rows[0].password_hash).toBeNull(); // nadie escribió su contraseña
  });

  test('por WhatsApp devuelve el enlace wa.me y exige celular', async () => {
    const sin = await api().post('/api/platform/schools').set(auth(saToken)).send(nuevoColegio({ channel: 'whatsapp' }));
    expect(sin.status).toBe(400);
    const con = await api().post('/api/platform/schools').set(auth(saToken))
      .send(nuevoColegio({ channel: 'whatsapp', phone: '987654321' }));
    expect(con.status).toBe(201);
    expect(con.body.invitation.whatsapp_url).toMatch(/^https:\/\/wa\.me\/51987654321\?text=/);
  });

  test('los permisos de cada rol base siguen la plantilla', async () => {
    const res = await api().post('/api/platform/schools').set(auth(saToken)).send(nuevoColegio());
    const id = res.body.school.id;
    const { rows: catalogo } = await db.query(`SELECT codigo FROM permission`);

    expect((await permisosDeRol(id, 'Director')).length).toBe(catalogo.length);
    expect(await permisosDeRol(id, 'Apoderado')).toEqual([]);

    const docente = await permisosDeRol(id, 'Docente');
    expect(docente).toContain('calificaciones.crear');
    expect(docente).toContain('estudiantes.ver');
    expect(docente).not.toContain('estudiantes.crear');
    expect(docente).not.toContain('usuarios.crear');

    const admin = await permisosDeRol(id, 'Administrativo');
    expect(admin).toEqual(expect.arrayContaining(['matriculas.crear', 'estudiantes.eliminar', 'secciones.editar', 'calificaciones.ver']));
    expect(admin).not.toContain('roles.ver');
    expect(admin).not.toContain('colegio.editar');
    expect(admin).not.toContain('usuarios.crear');
    expect(admin).not.toContain('calificaciones.crear');
  });

  test('el director activa su cuenta con el enlace y entra con todos los permisos', async () => {
    const body = nuevoColegio();
    const res = await api().post('/api/platform/schools').set(auth(saToken)).send(body);
    const accepted = await api().post('/api/auth/invitation/accept').set('X-Forwarded-For', newIp())
      .send({ token: tokenDe(res.body.invitation.url), password: 'ClaveNueva2026' });
    expect(accepted.status).toBe(200);
    const { res: loginRes } = await login({ email: body.email, password: 'ClaveNueva2026' });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.person.fk_school_id).toBe(res.body.school.id);
  });

  test('un identificador o usuario repetido responde 409 y no deja nada a medias', async () => {
    const body = nuevoColegio();
    expect((await api().post('/api/platform/schools').set(auth(saToken)).send(body)).status).toBe(201);
    const repetido = await api().post('/api/platform/schools').set(auth(saToken))
      .send({ ...nuevoColegio(), slugSchool: body.slugSchool });
    expect(repetido.status).toBe(409);
    const { rows } = await db.query(`SELECT COUNT(*)::int AS n FROM school WHERE slug = $1`, [body.slugSchool]);
    expect(rows[0].n).toBe(1);
  });

  test('valida los datos', async () => {
    const res = await api().post('/api/platform/schools').set(auth(saToken)).send(nuevoColegio({ slugSchool: 'con espacios' }));
    expect(res.status).toBe(400);
  });
});

describe('lista y estado de colegios', () => {
  test('lista los colegios con sus cifras', async () => {
    const creado = await api().post('/api/platform/schools').set(auth(saToken)).send(nuevoColegio());
    const res = await api().get('/api/platform/schools').set(auth(saToken));
    expect(res.status).toBe(200);
    const fila = res.body.find((s) => s.id === creado.body.school.id);
    expect(fila).toMatchObject({ users: 1, pending_users: 1, students: 0, roles: 4, status: 'activo' });
  });

  test('suspender bloquea el acceso del colegio y reactivar lo devuelve', async () => {
    const C = await createSchool();
    const user = await createUser({ schoolId: C });
    const { token } = await login(user);
    expect((await api().get('/api/students').set(auth(token))).status).toBe(200);

    const off = await api().patch(`/api/platform/schools/${C}/status`).set(auth(saToken)).send({ status: 'inactivo' });
    expect(off.status).toBe(200);
    expect((await api().get('/api/students').set(auth(token))).status).toBe(401);

    await api().patch(`/api/platform/schools/${C}/status`).set(auth(saToken)).send({ status: 'activo' });
    expect((await login(user)).res.status).toBe(200);

    const { rows } = await db.query(
      `SELECT event FROM auth_audit_log WHERE fk_school_id = $1 AND event LIKE 'platform_school_%' ORDER BY id`, [C],
    );
    expect(rows.map((r) => r.event)).toEqual(['platform_school_suspended', 'platform_school_activated']);
  });

  test('estado inválido o colegio inexistente', async () => {
    const C = await createSchool();
    expect((await api().patch(`/api/platform/schools/${C}/status`).set(auth(saToken)).send({ status: 'borrado' })).status).toBe(400);
    expect((await api().patch('/api/platform/schools/99999999/status').set(auth(saToken)).send({ status: 'activo' })).status).toBe(404);
  });
});

describe('agregar roles base a un colegio existente', () => {
  test('crea solo los que faltan y no toca los que ya tiene', async () => {
    const C = await createSchool();
    const director = await createRole(C, 'director', ['estudiantes.ver']); // con otros permisos, a propósito
    const res = await api().post(`/api/platform/schools/${C}/role-templates`).set(auth(saToken));
    expect(res.status).toBe(200);
    expect(res.body.created.map((r) => r.name)).toEqual(['Administrativo', 'Docente', 'Apoderado']);

    const { rows } = await db.query(`SELECT COUNT(*)::int AS n FROM rol_permission WHERE fk_rol_id = $1`, [director]);
    expect(rows[0].n).toBe(1);

    const otraVez = await api().post(`/api/platform/schools/${C}/role-templates`).set(auth(saToken));
    expect(otraVez.body.created).toEqual([]);
    expect(otraVez.body.message).toMatch(/ya tenía/);
  });

  test('las plantillas tienen nombres únicos', () => {
    const nombres = ROLE_TEMPLATES.map((t) => t.name.toLowerCase());
    expect(new Set(nombres).size).toBe(nombres.length);
  });
});

describe('usuarios y roles de un colegio concreto', () => {
  let C;
  let rolDocente;

  beforeAll(async () => {
    const res = await api().post('/api/platform/schools').set(auth(saToken)).send(nuevoColegio());
    C = res.body.school.id;
    const roles = await api().get(`/api/platform/schools/${C}/roles`).set(auth(saToken));
    rolDocente = roles.body.data.find((r) => r.name === 'Docente').id;
  });

  test('lista los roles del colegio', async () => {
    const res = await api().get(`/api/platform/schools/${C}/roles`).set(auth(saToken));
    expect(res.status).toBe(200);
    expect(res.body.data.map((r) => r.name).sort()).toEqual(['Administrativo', 'Apoderado', 'Director', 'Docente']);
  });

  test('crea un usuario con invitación en ese colegio, lo lista, reenvía y revoca', async () => {
    const s = `${Date.now()}`;
    const creado = await api().post(`/api/platform/schools/${C}/users`).set(auth(saToken)).send({
      name: 'Pedro Docente', dni: s.slice(-8), email: `pedro${s}@example.com`, username: `pedro${s}`,
      fk_rol: rolDocente, channel: 'copy_link',
    });
    expect(creado.status).toBe(201);
    const userId = creado.body.data.id;

    const { rows } = await db.query(`SELECT p.fk_school_id FROM users u JOIN people p ON p.id = u.fk_people_id WHERE u.id = $1`, [userId]);
    expect(rows[0].fk_school_id).toBe(C);

    const lista = await api().get(`/api/platform/schools/${C}/users`).set(auth(saToken));
    expect(lista.status).toBe(200);
    expect(lista.body.find((u) => u.user_id === userId)).toMatchObject({ role_name: 'Docente', pending_invitation: true });

    const reenvio = await api().post(`/api/platform/schools/${C}/users/${userId}/invitation`).set(auth(saToken)).send({ channel: 'copy_link' });
    expect(reenvio.status).toBe(201);
    const revocar = await api().post(`/api/platform/schools/${C}/users/${userId}/invitation/revoke`).set(auth(saToken));
    expect(revocar.status).toBe(200);

    // La auditoría se escribe al terminar la respuesta: se espera a que llegue la última
    let n = 0;
    for (let i = 0; i < 20 && n < 3; i += 1) {
      const { rows: audit } = await db.query(
        `SELECT COUNT(*)::int AS n FROM auth_audit_log WHERE fk_school_id = $1 AND event = 'platform_school_action'`, [C],
      );
      n = audit[0].n;
      if (n < 3) await sleep(100);
    }
    expect(n).toBeGreaterThanOrEqual(3);
  });

  test('no puede asignar un rol de otro colegio', async () => {
    const otro = await createSchool();
    const ajeno = await createRole(otro, 'ajeno', []);
    const s = `${Date.now()}`;
    const res = await api().post(`/api/platform/schools/${C}/users`).set(auth(saToken)).send({
      name: 'Intruso', dni: s.slice(-8), email: `intruso${s}@example.com`, username: `intruso${s}`,
      fk_rol: ajeno, channel: 'copy_link',
    });
    expect(res.status).toBe(400);
  });

  test('ignora el fk_school_id que mande el cliente', async () => {
    const otro = await createSchool();
    const res = await api().get(`/api/platform/schools/${C}/users?idSchool=${otro}`).set(auth(saToken));
    expect(res.status).toBe(200);
    expect(res.body.length).toBeGreaterThan(0); // trae los de C, no los de "otro" (vacío)
  });

  test('colegio inexistente o id inválido', async () => {
    expect((await api().get('/api/platform/schools/99999999/users').set(auth(saToken))).status).toBe(404);
    expect((await api().get('/api/platform/schools/abc/users').set(auth(saToken))).status).toBe(400);
  });

  test('un director de colegio no puede usar el panel', async () => {
    expect((await api().get(`/api/platform/schools/${C}/users`).set(auth(directorToken))).status).toBe(403);
    expect((await api().get(`/api/platform/schools/${C}/roles`).set(auth(directorToken))).status).toBe(403);
    expect((await api().post(`/api/platform/schools/${C}/role-templates`).set(auth(directorToken))).status).toBe(403);
    expect((await api().patch(`/api/platform/schools/${C}/status`).set(auth(directorToken)).send({ status: 'inactivo' })).status).toBe(403);
  });
});
