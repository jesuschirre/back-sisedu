import { jest } from '@jest/globals';
import { api, auth, createSchool, createUser, db, login } from './helpers.js';
import { detectImageType, LOGO_MAX_BYTES } from '../routers/controllerBranding.js';

jest.setTimeout(30000);

// PNG real de 1x1 px
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20)]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(10)]);

let A; let B; let admin; let reader; let otherAdmin; let superToken;

beforeAll(async () => {
  A = await createSchool('Colegio Marca A');
  B = await createSchool('Colegio Marca B');
  admin = (await login(await createUser({ schoolId: A, permissions: ['colegio.ver', 'colegio.editar'] }))).token;
  reader = (await login(await createUser({ schoolId: A, permissions: [] }))).token;
  otherAdmin = (await login(await createUser({ schoolId: B, permissions: ['colegio.editar'] }))).token;
  superToken = (await login(await createUser({ isSuperadmin: true }))).token;
});

describe('detectImageType', () => {
  test('reconoce PNG, JPG y WebP por su contenido', () => {
    expect(detectImageType(PNG)).toBe('image/png');
    expect(detectImageType(JPEG)).toBe('image/jpeg');
    expect(detectImageType(WEBP)).toBe('image/webp');
  });
  test('rechaza otros contenidos', () => {
    expect(detectImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull();
    expect(detectImageType(Buffer.from('GIF89a......'))).toBeNull();
    expect(detectImageType(Buffer.alloc(3))).toBeNull();
  });
});

describe('GET /api/branding', () => {
  test('exige sesión', async () => {
    const res = await api().get('/api/branding');
    expect(res.status).toBe(401);
  });

  test('cualquier usuario del colegio la ve, aunque no tenga permisos', async () => {
    const res = await api().get('/api/branding').set(auth(reader));
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ name: 'Colegio Marca A', primary_color: null, logo: null, logo_updated_at: null });
  });

  test('el superadmin sin colegio recibe la marca de EDUSIS+', async () => {
    const res = await api().get('/api/branding').set(auth(superToken));
    expect(res.status).toBe(200);
    expect(res.body.data.name).toBe('EDUSIS+');
  });
});

describe('PUT /api/branding (color)', () => {
  test('sin colegio.editar: 403', async () => {
    const res = await api().put('/api/branding').set(auth(reader)).send({ primary_color: '#8C1D40' });
    expect(res.status).toBe(403);
  });

  test('guarda el color en mayúsculas', async () => {
    const res = await api().put('/api/branding').set(auth(admin)).send({ primary_color: '#8c1d40' });
    expect(res.status).toBe(200);
    const get = await api().get('/api/branding').set(auth(reader));
    expect(get.body.data.primary_color).toBe('#8C1D40');
  });

  test.each(['#12', '8C1D40', 'rojo', '#GGGGGG', '#FFF'])('rechaza %s', async (color) => {
    const res = await api().put('/api/branding').set(auth(admin)).send({ primary_color: color });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/#RRGGBB|HEX/);
  });

  test('null o vacío vuelve al color de EDUSIS+', async () => {
    await api().put('/api/branding').set(auth(admin)).send({ primary_color: '#8C1D40' });
    const res = await api().put('/api/branding').set(auth(admin)).send({ primary_color: '' });
    expect(res.status).toBe(200);
    const { rows } = await db.query('SELECT primary_color FROM school WHERE id = $1', [A]);
    expect(rows[0].primary_color).toBeNull();
  });

  test('el superadmin sin colegio no tiene marca que editar', async () => {
    const res = await api().put('/api/branding').set(auth(superToken)).send({ primary_color: '#8C1D40' });
    expect(res.status).toBe(400);
  });

  test('no se puede cambiar la marca de otro colegio', async () => {
    await api().put('/api/branding').set(auth(admin)).send({ primary_color: '#2E7D32', fk_school_id: B, id: B });
    const { rows } = await db.query('SELECT primary_color FROM school WHERE id = $1', [B]);
    expect(rows[0].primary_color).toBeNull();
  });
});

describe('PUT /api/branding/logo', () => {
  const upload = (token, body, type = 'image/png') =>
    api().put('/api/branding/logo').set(auth(token)).set('Content-Type', type).send(body);

  test('sin colegio.editar: 403', async () => {
    const res = await upload(reader, PNG);
    expect(res.status).toBe(403);
  });

  test('sube un PNG y se devuelve como data URL', async () => {
    const res = await upload(admin, PNG);
    expect(res.status).toBe(200);
    const get = await api().get('/api/branding').set(auth(reader));
    expect(get.body.data.logo).toBe(`data:image/png;base64,${PNG.toString('base64')}`);
    expect(get.body.data.logo_updated_at).toBeTruthy();
  });

  test('el tipo guardado sale del contenido, no del Content-Type', async () => {
    const res = await upload(admin, JPEG, 'image/png');
    expect(res.status).toBe(200);
    const { rows } = await db.query('SELECT logo_mime FROM school WHERE id = $1', [A]);
    expect(rows[0].logo_mime).toBe('image/jpeg');
  });

  test('rechaza un archivo que no es imagen aunque diga image/png', async () => {
    const res = await upload(admin, Buffer.from('<script>alert(1)</script> no soy una imagen'));
    expect(res.status).toBe(400);
  });

  test('rechaza SVG (415)', async () => {
    const res = await upload(admin, '<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'image/svg+xml');
    expect(res.status).toBe(415);
  });

  test('rechaza JSON en lugar de una imagen (415)', async () => {
    const res = await api().put('/api/branding/logo').set(auth(admin)).send({ logo: PNG.toString('base64') });
    expect(res.status).toBe(415);
  });

  test('rechaza más de 200 KB (413)', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(LOGO_MAX_BYTES)]);
    const res = await upload(admin, big);
    expect(res.status).toBe(413);
    expect(res.body.error).toMatch(/200 KB/);
  });

  test('el logo de un colegio no afecta a otro', async () => {
    await upload(admin, PNG);
    const res = await api().get('/api/branding').set(auth(otherAdmin));
    expect(res.body.data.logo).toBeNull();
  });

  test('DELETE quita el logo', async () => {
    await upload(admin, PNG);
    const res = await api().delete('/api/branding/logo').set(auth(admin));
    expect(res.status).toBe(200);
    const get = await api().get('/api/branding').set(auth(reader));
    expect(get.body.data.logo).toBeNull();
  });

  test('DELETE sin colegio.editar: 403', async () => {
    const res = await api().delete('/api/branding/logo').set(auth(reader));
    expect(res.status).toBe(403);
  });
});

describe('GET /api/schools no devuelve el binario del logo', () => {
  test('solo indica si hay logo', async () => {
    await api().put('/api/branding/logo').set(auth(admin)).set('Content-Type', 'image/png').send(PNG);
    const res = await api().get('/api/schools').set(auth(admin));
    expect(res.status).toBe(200);
    expect(res.body.data[0]).not.toHaveProperty('logo');
    expect(res.body.data[0].has_logo).toBe(true);
  });
});
