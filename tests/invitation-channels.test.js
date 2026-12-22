import {
  api, auth, createRole, createSchool, createUser, db, login, newIp,
} from './helpers.js';
import { normalizePhone } from '../utils/phone.js';
import { CHANNEL_IDS, getChannel } from '../channels/index.js';

let schoolId;
let adminToken;
let rolId;

beforeAll(async () => {
  schoolId = await createSchool('Colegio Canales');
  const admin = await createUser({ schoolId });
  adminToken = (await login(admin)).token;
  rolId = await createRole(schoolId, 'Docente', ['estudiantes.ver']);
});
afterAll(() => db.end());

let n = 0;
const nuevo = (extra = {}) => {
  n += 1;
  const s = `${Date.now() % 1e6}${n}`;
  return {
    name: 'Rosa Quispe', dni: `4${s.slice(-7).padStart(7, '0')}`, email: `canal${s}@example.com`,
    username: `canal${s}`, fk_rol: rolId, ...extra,
  };
};
const crear = (body) => api().post('/api/users').set(auth(adminToken)).send(body);
const reenviar = (id, body = {}) => api().post(`/api/users/${id}/invitation`).set(auth(adminToken)).send(body);
const revocar = (id) => api().post(`/api/users/${id}/invitation/revoke`).set(auth(adminToken));
const enviado = (id, channel) => api().post(`/api/users/${id}/invitation/sent`).set(auth(adminToken)).send({ channel });
const historial = (id) => api().get(`/api/users/${id}/invitations`).set(auth(adminToken));
const tokenDe = (url) => new URL(url).hash.replace('#token=', '');
const check = (token) => api().post('/api/auth/invitation/check').set('X-Forwarded-For', newIp()).send({ token });

describe('normalización del celular (Perú)', () => {
  test.each([
    ['987654321', '51987654321'],
    ['987 654 321', '51987654321'],
    ['+51 987-654-321', '51987654321'],
    ['51987654321', '51987654321'],
    ['0051987654321', '51987654321'],
    ['(51) 987654321', '51987654321'],
    ['+1 415 555 2671', '14155552671'],
  ])('%s → %s', (entrada, esperado) => expect(normalizePhone(entrada)).toBe(esperado));

  test.each(['12345', '887654321', '01 4567890', '+51 87654321', 'abc', '98765432a'])('rechaza %s', (entrada) => {
    expect(normalizePhone(entrada)).toBeNull();
  });
});

describe('canales', () => {
  test('todos los canales cumplen la interfaz común', () => {
    for (const id of CHANNEL_IDS) {
      const c = getChannel(id);
      expect(c.id).toMatch(/^[a-z_]+$/);
      expect(typeof c.label).toBe('string');
      expect(typeof c.requiresPhone).toBe('boolean');
      expect(typeof c.deliver).toBe('function');
    }
  });

  test('WhatsApp: devuelve un enlace wa.me con el celular normalizado y el mensaje', async () => {
    const res = await crear(nuevo({ phone: '987 654 321', channel: 'whatsapp' }));
    expect(res.status).toBe(201);
    const inv = res.body.invitation;
    expect(inv.channel).toBe('whatsapp');
    expect(inv.status).toBe('pendiente');

    const wa = new URL(inv.whatsapp_url);
    expect(wa.origin).toBe('https://wa.me');
    expect(wa.pathname).toBe('/51987654321');
    const texto = wa.searchParams.get('text');
    expect(texto).toContain('Rosa Quispe');
    expect(texto).toContain('Colegio Canales');
    expect(texto).toContain(inv.url);

    const { rows } = await db.query('SELECT phone FROM people WHERE id = $1', [res.body.data.person_id]);
    expect(rows[0].phone).toBe('51987654321');
  });

  test('copiar enlace: es el canal por defecto y no exige celular', async () => {
    const res = await crear(nuevo());
    expect(res.status).toBe(201);
    expect(res.body.invitation.channel).toBe('copy_link');
    expect(res.body.invitation.whatsapp_url).toBeUndefined();
    expect(res.body.invitation.url).toMatch(/\/invitacion#token=/);
  });

  test('WhatsApp sin celular o con un celular inválido se rechaza sin crear el usuario', async () => {
    const sin = nuevo({ channel: 'whatsapp' });
    expect((await crear(sin)).status).toBe(400);
    const malo = nuevo({ channel: 'whatsapp', phone: '12345' });
    const res = await crear(malo);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/celular/);
    const { rows } = await db.query('SELECT 1 FROM users WHERE email = ANY($1)', [[sin.email, malo.email]]);
    expect(rows).toHaveLength(0);
  });

  test('un canal desconocido (o de pago) se rechaza', async () => {
    expect((await crear(nuevo({ channel: 'sms' }))).status).toBe(400);
    expect((await crear(nuevo({ channel: 'email' }))).status).toBe(400);
  });
});

describe('registro, reenvío y revocación', () => {
  test('el envío queda registrado con canal y fecha', async () => {
    const res = await crear(nuevo({ phone: '912345678', channel: 'whatsapp' }));
    const id = res.body.data.id;
    let h = (await historial(id)).body;
    expect(h).toHaveLength(1);
    expect(h[0].sent_at).toBeNull();

    // El admin terminó copiando el enlace en vez de usar WhatsApp
    const marca = await enviado(id, 'copy_link');
    expect(marca.status).toBe(200);
    h = (await historial(id)).body;
    expect(h[0].channel).toBe('copy_link');
    expect(h[0].sent_at).not.toBeNull();
    expect(h[0].status).toBe('pendiente');

    const lista = (await api().get('/api/users').set(auth(adminToken))).body.find((u) => u.user_id === id);
    expect(lista.invitation_status).toBe('pendiente');
    expect(lista.invitation_channel).toBe('copy_link');
    expect(lista.phone).toBe('51912345678');
  });

  test('reenviar invalida el token anterior y puede cambiar de canal y celular', async () => {
    const res = await crear(nuevo());
    const id = res.body.data.id;
    const viejo = tokenDe(res.body.invitation.url);

    const r = await reenviar(id, { channel: 'whatsapp', phone: '+51 955 444 333' });
    expect(r.status).toBe(201);
    expect(new URL(r.body.invitation.whatsapp_url).pathname).toBe('/51955444333');

    expect((await check(viejo)).status).toBe(400);
    expect((await check(tokenDe(r.body.invitation.url))).status).toBe(200);

    const h = (await historial(id)).body;
    expect(h.map((i) => i.status)).toEqual(['pendiente', 'revocada']);
  });

  test('reenviar por WhatsApp usa el celular guardado si no se envía otro', async () => {
    const res = await crear(nuevo({ phone: '987111222' }));
    const r = await reenviar(res.body.data.id, { channel: 'whatsapp' });
    expect(r.status).toBe(201);
    expect(new URL(r.body.invitation.whatsapp_url).pathname).toBe('/51987111222');

    const sinCel = await crear(nuevo());
    const r2 = await reenviar(sinCel.body.data.id, { channel: 'whatsapp' });
    expect(r2.status).toBe(400);
    expect(r2.body.error).toMatch(/celular/);
  });

  test('revocar: el enlace deja de servir y el estado queda "revocada"', async () => {
    const res = await crear(nuevo());
    const id = res.body.data.id;
    const token = tokenDe(res.body.invitation.url);

    expect((await revocar(id)).status).toBe(200);
    expect((await check(token)).status).toBe(400);
    expect((await historial(id)).body[0].status).toBe('revocada');
    expect((await revocar(id)).status).toBe(409); // ya no hay nada pendiente
    expect((await enviado(id, 'copy_link')).status).toBe(404);

    const { rows } = await db.query(
      `SELECT 1 FROM auth_audit_log WHERE event = 'invitation_revoked' AND fk_user_id = $1`, [id],
    );
    expect(rows).toHaveLength(1);
  });

  test('estados "usada" y "expirada"', async () => {
    const usada = await crear(nuevo());
    const accept = await api().post('/api/auth/invitation/accept').set('X-Forwarded-For', newIp())
      .send({ token: tokenDe(usada.body.invitation.url), password: 'Patio-Verde-2031' });
    expect(accept.status).toBe(200);
    expect((await historial(usada.body.data.id)).body[0].status).toBe('usada');
    expect((await reenviar(usada.body.data.id)).status).toBe(409);

    const vencida = await crear(nuevo());
    await db.query(
      `UPDATE auth_tokens SET expires_at = NOW() - interval '1 minute' WHERE fk_user_id = $1`, [vencida.body.data.id],
    );
    expect((await historial(vencida.body.data.id)).body[0].status).toBe('expirada');
  });

  test('no se puede ver, reenviar ni revocar invitaciones de otro colegio', async () => {
    const otro = await createSchool();
    const ajeno = await createUser({ schoolId: otro });
    await db.query('UPDATE users SET password_hash = NULL WHERE id = $1', [ajeno.id]);
    expect((await historial(ajeno.id)).body).toEqual([]);
    expect((await reenviar(ajeno.id)).status).toBe(404);
    expect((await revocar(ajeno.id)).status).toBe(404);
    expect((await enviado(ajeno.id, 'copy_link')).status).toBe(404);
  });

  test('reenviar y revocar exigen usuarios.crear', async () => {
    const soloVer = await createUser({ schoolId, permissions: ['usuarios.ver'] });
    const { token } = await login(soloVer);
    const res = await crear(nuevo());
    const id = res.body.data.id;
    expect((await api().post(`/api/users/${id}/invitation`).set(auth(token)).send({})).status).toBe(403);
    expect((await api().post(`/api/users/${id}/invitation/revoke`).set(auth(token))).status).toBe(403);
    expect((await api().get(`/api/users/${id}/invitations`).set(auth(token))).status).toBe(200);
  });
});
