import { api, auth, db, login, createSchool, createUser, createPerson, createRole, assignRole } from './helpers.js';
import { generarFacturas, MODULOS } from '../utils/suscripciones.js';

const one = async (sql, p) => (await db.query(sql, p)).rows[0];
const tokenFor = async (u) => (await login(u)).token;
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c40000000049454e44ae426082', 'hex');

let sa; // token superadmin
let saUser;
let seq = 0;

// Colegio con suscripción y un director con todos los permisos
const colegio = async ({ status = 'prueba', trialDias = 30, planId = null, gracia = 7, ciclo = 'mensual', precio = null } = {}) => {
  const schoolId = await createSchool();
  await db.query(
    `INSERT INTO subscriptions (fk_school_id, status, trial_ends_at, fk_plan_id, grace_days, billing_cycle, agreed_price, starts_at)
     VALUES ($1, $2, CURRENT_DATE + $3::int, $4, $5, $6, $7, CURRENT_DATE - 400)`,
    [schoolId, status, trialDias, planId, gracia, ciclo, precio],
  );
  const director = await createUser({ schoolId });
  return { schoolId, director, token: await tokenFor(director) };
};

const plan = async ({ pricing = 'por_alumno', price = '5.00', modules = ['pagos'], limit = null } = {}) => {
  seq += 1;
  return (await one(
    `INSERT INTO plans (name, pricing_type, price, student_limit, modules) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [`Plan test ${Date.now()}-${seq}`, pricing, price, limit, modules],
  )).id;
};

const alumnosActivos = async (schoolId, n, { status = 'activo', fecha = '2026-03-01' } = {}) => {
  const periodo = (await one(`INSERT INTO academic_periods (name, year, status, fk_school_id) VALUES ('Año', 2026, 'Activo', $1) RETURNING id`, [schoolId])).id;
  for (let i = 0; i < n; i += 1) {
    const st = (await one(`INSERT INTO student (fk_people_id) VALUES ($1) RETURNING id`, [await createPerson(schoolId, `Alumno ${i}`)])).id;
    await db.query(
      `INSERT INTO enrollment (date, status, fk_school_id, fk_student_id, fk_academic_periods) VALUES ($1, $2, $3, $4, $5)`,
      [fecha, status, schoolId, st, periodo],
    );
  }
};

const facturar = async (corte, schoolId) => {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const out = await generarFacturas(client, { corte, schoolId });
    await client.query('COMMIT');
    return out;
  } finally { client.release(); }
};

const factura = async (schoolId, { amount = '100.00', dueOffset = 10 } = {}) => (await one(
  `INSERT INTO platform_invoices (fk_school_id, fk_subscription_id, plan_name, pricing_type, billing_cycle, period_start, period_end,
                                  cutoff_date, billable_students, unit_price, months, amount, due_date)
   SELECT $1, s.id, 'Plan', 'fijo', 'mensual', CURRENT_DATE - 30 - $3::int, CURRENT_DATE - $3::int, CURRENT_DATE - 30, 0, $2, 1, $2, CURRENT_DATE + $3::int
     FROM subscriptions s WHERE s.fk_school_id = $1 RETURNING id`,
  [schoolId, amount, dueOffset],
)).id;

beforeAll(async () => {
  saUser = await createUser({ isSuperadmin: true });
  sa = await tokenFor(saUser);
});
afterAll(() => db.end());

describe('prueba gratis', () => {
  test('al crear un colegio desde el panel empieza una prueba de 30 días con todos los módulos', async () => {
    const s = `${Date.now()}`;
    const res = await api().post('/api/platform/schools').set(auth(sa)).send({
      nameSchool: `Colegio Sub ${s}`, slugSchool: `sub-${s}`, contactEmailSchool: `c${s}@example.com`,
      name: 'Rosa', dni: s.slice(-8), email: `rosa${s}@example.com`, username: `rosa${s}`, channel: 'copy_link',
    });
    expect(res.status).toBe(201);
    const schoolId = res.body.school?.id ?? res.body.schoolId ?? res.body.id;
    const sub = await one(`SELECT status, trial_ends_at - CURRENT_DATE AS dias FROM subscriptions WHERE fk_school_id = $1`, [schoolId]);
    expect(sub.status).toBe('prueba');
    expect(Number(sub.dias)).toBe(30);
    const audit = await one(`SELECT COUNT(*)::int AS n FROM subscription_audit_log WHERE fk_school_id = $1 AND action = 'prueba_iniciada'`, [schoolId]);
    expect(audit.n).toBe(1);
  });

  test('la sesión trae los módulos y el estado de la suscripción', async () => {
    const c = await colegio();
    const res = await api().get('/api/auth/me').set(auth(c.token));
    expect(res.status).toBe(200);
    expect(res.body.subscription.status).toBe('prueba');
    expect(res.body.subscription.modules).toEqual(MODULOS);
    expect(res.body.subscription.acceso).toBe('completo');
  });

  test('prueba que vence en 3 días muestra aviso; vencida dentro de la gracia, mora; fuera, solo lectura', async () => {
    const aviso = await colegio({ trialDias: 3 });
    let e = (await api().get('/api/suscripcion/estado').set(auth(aviso.token))).body.data;
    expect(e.acceso).toBe('aviso');
    expect(e.banner.mensaje).toMatch(/vence en 3 días/);

    const mora = await colegio({ trialDias: -2, gracia: 7 });
    e = (await api().get('/api/suscripcion/estado').set(auth(mora.token))).body.data;
    expect(e.acceso).toBe('mora');
    expect(e.banner.mensaje).toMatch(/5 días/);

    const fuera = await colegio({ trialDias: -10, gracia: 7 });
    e = (await api().get('/api/suscripcion/estado').set(auth(fuera.token))).body.data;
    expect(e.acceso).toBe('solo_lectura');
    expect((await one(`SELECT status FROM subscriptions WHERE fk_school_id = $1`, [fuera.schoolId])).status).toBe('vencida');
  });
});

describe('módulos del plan (feature flags)', () => {
  test('un módulo fuera del plan se bloquea en el backend; los incluidos funcionan', async () => {
    const p = await plan({ modules: ['comunicaciones'] });
    const c = await colegio({ status: 'activa', planId: p });
    const pagos = await api().get('/api/pagos/caja-del-dia').set(auth(c.token));
    expect(pagos.status).toBe(403);
    expect(pagos.body.code).toBe('MODULO_NO_INCLUIDO');
    expect((await api().get('/api/cobros/conceptos').set(auth(c.token))).status).toBe(403);
    expect((await api().get('/api/libreta/1').set(auth(c.token))).body.code).toBe('MODULO_NO_INCLUIDO');
    expect((await api().get('/api/avisos').set(auth(c.token))).status).toBe(200);
    // Las funciones base no dependen del plan
    expect((await api().get('/api/students').set(auth(c.token))).status).toBe(200);
  });

  test('la sesión solo lista los módulos del plan', async () => {
    const p = await plan({ modules: ['pagos', 'libretas'] });
    const c = await colegio({ status: 'activa', planId: p });
    const me = await api().get('/api/auth/me').set(auth(c.token));
    expect(me.body.subscription.modules).toEqual(['pagos', 'libretas']);
  });
});

describe('modo solo lectura', () => {
  test('puede leer pero no crear ni editar; la suscripción sigue accesible para pagar', async () => {
    const c = await colegio({ trialDias: -30, gracia: 5 });
    expect((await api().get('/api/students').set(auth(c.token))).status).toBe(200);
    const crear = await api().post('/api/level').set(auth(c.token)).send({ name: 'Primaria' });
    expect(crear.status).toBe(423);
    expect(crear.body.code).toBe('SOLO_LECTURA');
    expect((await api().get('/api/suscripcion').set(auth(c.token))).status).toBe(200);
    // Los datos no se borran
    expect((await one(`SELECT COUNT(*)::int AS n FROM school WHERE id = $1`, [c.schoolId])).n).toBe(1);
  });

  test('el superadmin no queda bloqueado por la suscripción de ningún colegio', async () => {
    const res = await api().get('/api/platform/suscripciones/resumen').set(auth(sa));
    expect(res.status).toBe(200);
  });
});

describe('facturación mensual', () => {
  test('por alumno: cuenta solo las matrículas activas a la fecha de corte', async () => {
    const p = await plan({ pricing: 'por_alumno', price: '4.50' });
    const c = await colegio({ status: 'activa', planId: p });
    await alumnosActivos(c.schoolId, 3);
    await alumnosActivos(c.schoolId, 2, { status: 'retirado' });
    await alumnosActivos(c.schoolId, 4, { fecha: '2027-05-01' }); // después del corte
    const out = await facturar('2027-01-01', c.schoolId);
    expect(out.creadas).toHaveLength(1);
    const f = await one(`SELECT * FROM platform_invoices WHERE fk_school_id = $1`, [c.schoolId]);
    expect(f.billable_students).toBe(3);
    expect(f.amount).toBe('13.50');
    expect(f.period_start.toISOString().slice(0, 10)).toBe('2027-01-01');
    // Idempotente: no duplica la del mismo periodo
    expect((await facturar('2027-01-15', c.schoolId)).creadas).toHaveLength(0);
  });

  test('fijo usa el precio acordado; anual cobra 12 meses', async () => {
    const p = await plan({ pricing: 'fijo', price: '300.00' });
    const mensual = await colegio({ status: 'activa', planId: p, precio: '250.00' });
    await facturar('2027-02-01', mensual.schoolId);
    expect((await one(`SELECT amount FROM platform_invoices WHERE fk_school_id = $1`, [mensual.schoolId])).amount).toBe('250.00');

    const anual = await colegio({ status: 'activa', planId: p, ciclo: 'anual' });
    await facturar('2027-02-01', anual.schoolId);
    const f = await one(`SELECT amount, months, to_char(period_end, 'YYYY-MM-DD') AS fin FROM platform_invoices WHERE fk_school_id = $1`, [anual.schoolId]);
    expect(f.amount).toBe('3600.00');
    expect(f.months).toBe(12);
    expect(f.fin).toBe('2028-01-31');
  });

  test('los colegios en prueba no se facturan', async () => {
    const c = await colegio();
    expect((await facturar('2027-03-01', c.schoolId)).creadas).toHaveLength(0);
  });

  test('el superadmin genera facturas desde el panel', async () => {
    const p = await plan({ pricing: 'fijo', price: '80.00' });
    const c = await colegio({ status: 'activa', planId: p });
    const res = await api().post('/api/platform/suscripciones/facturas/generar').set(auth(sa)).send({ fecha_corte: '2027-04-01', fk_school_id: c.schoolId });
    expect(res.status).toBe(200);
    expect(res.body.creadas).toBe(1);
  });
});

describe('pagos y reactivación', () => {
  test('factura vencida fuera de la gracia → solo lectura; al registrar el pago se reactiva', async () => {
    const p = await plan({ pricing: 'fijo', price: '100.00' });
    const c = await colegio({ status: 'activa', planId: p, gracia: 3 });
    const fid = await factura(c.schoolId, { amount: '100.00', dueOffset: -10 });
    expect((await api().post('/api/level').set(auth(c.token)).send({ name: 'Inicial' })).status).toBe(423);
    expect((await one(`SELECT status FROM subscriptions WHERE fk_school_id = $1`, [c.schoolId])).status).toBe('vencida');

    // Parcial: sigue en solo lectura
    let r = await api().post(`/api/platform/suscripciones/facturas/${fid}/pagos`).set(auth(sa)).send({ amount: '40.00', method: 'efectivo' });
    expect(r.status).toBe(201);
    expect(r.body.factura_estado).toBe('pendiente');
    expect((await api().post('/api/level').set(auth(c.token)).send({ name: 'Inicial' })).status).toBe(423);

    // No se puede pagar más que el saldo
    r = await api().post(`/api/platform/suscripciones/facturas/${fid}/pagos`).set(auth(sa)).send({ amount: '70.00', method: 'efectivo' });
    expect(r.status).toBe(400);

    r = await api().post(`/api/platform/suscripciones/facturas/${fid}/pagos`).set(auth(sa)).send({ amount: '60.00', method: 'yape', operation_number: `OP${Date.now()}` });
    expect(r.status).toBe(201);
    expect(r.body.factura_estado).toBe('pagada');
    expect(r.body.estado.acceso).toBe('completo');
    expect((await one(`SELECT status FROM subscriptions WHERE fk_school_id = $1`, [c.schoolId])).status).toBe('activa');
    expect((await api().post('/api/level').set(auth(c.token)).send({ name: 'Inicial' })).status).toBe(201);
    const acciones = (await db.query(`SELECT action FROM subscription_audit_log WHERE fk_school_id = $1`, [c.schoolId])).rows.map((x) => x.action);
    expect(acciones).toEqual(expect.arrayContaining(['pago_registrado', 'reactivada_por_pago', 'estado_automatico']));
  });

  test('factura por vencer en 5 días → aviso; vencida dentro de la gracia → mora', async () => {
    const p = await plan({ pricing: 'fijo', price: '50.00' });
    const c = await colegio({ status: 'activa', planId: p, gracia: 7 });
    const fid = await factura(c.schoolId, { amount: '50.00', dueOffset: 5 });
    expect((await api().get('/api/suscripcion/estado').set(auth(c.token))).body.data.acceso).toBe('aviso');
    await db.query(`UPDATE platform_invoices SET due_date = CURRENT_DATE - 2 WHERE id = $1`, [fid]);
    const e = (await api().get('/api/suscripcion/estado').set(auth(c.token))).body.data;
    expect(e.acceso).toBe('mora');
    expect((await api().post('/api/level').set(auth(c.token)).send({ name: 'Mora OK' })).status).toBe(201);
  });

  test('el colegio sube su voucher, queda por validar y al aprobarlo se paga la factura', async () => {
    const p = await plan({ pricing: 'fijo', price: '120.00' });
    const c = await colegio({ status: 'activa', planId: p });
    const fid = await factura(c.schoolId, { amount: '120.00' });
    const op = `YP${Date.now()}`;
    const up = await api().post(`/api/suscripcion/facturas/${fid}/pagos?amount=120&method=yape&operation_number=${op}`)
      .set(auth(c.token)).set('Content-Type', 'image/png').send(PNG);
    expect(up.status).toBe(201);
    // Número de operación repetido
    const dup = await api().post(`/api/suscripcion/facturas/${fid}/pagos?amount=1&method=yape&operation_number=${op}`)
      .set(auth(c.token)).set('Content-Type', 'image/png').send(PNG);
    expect([400, 409]).toContain(dup.status);
    // Archivo que no es imagen ni PDF
    const malo = await api().post(`/api/suscripcion/facturas/${fid}/pagos?amount=1&method=plin&operation_number=X${op}`)
      .set(auth(c.token)).set('Content-Type', 'image/png').send(Buffer.from('no soy una imagen'));
    expect(malo.status).toBe(400);

    const lista = await api().get('/api/platform/suscripciones/pagos?status=por_validar').set(auth(sa));
    expect(lista.body.data.some((x) => x.id === up.body.id)).toBe(true);
    const v = await api().get(`/api/platform/suscripciones/pagos/${up.body.id}/voucher`).set(auth(sa));
    expect(v.status).toBe(200);
    expect(v.headers['content-type']).toMatch(/image\/png/);

    const ok = await api().post(`/api/platform/suscripciones/pagos/${up.body.id}/aprobar`).set(auth(sa));
    expect(ok.status).toBe(200);
    expect(ok.body.factura_estado).toBe('pagada');
    const pago = await one(`SELECT status, validated_by FROM platform_payments WHERE id = $1`, [up.body.id]);
    expect(pago).toEqual({ status: 'aprobado', validated_by: saUser.id });
  });

  test('rechazar un voucher exige motivo y lo guarda', async () => {
    const p = await plan({ pricing: 'fijo', price: '30.00' });
    const c = await colegio({ status: 'activa', planId: p });
    const fid = await factura(c.schoolId, { amount: '30.00' });
    const up = await api().post(`/api/suscripcion/facturas/${fid}/pagos?amount=30&method=transferencia&operation_number=TR${Date.now()}`)
      .set(auth(c.token)).set('Content-Type', 'image/png').send(PNG);
    expect((await api().post(`/api/platform/suscripciones/pagos/${up.body.id}/rechazar`).set(auth(sa)).send({})).status).toBe(400);
    const r = await api().post(`/api/platform/suscripciones/pagos/${up.body.id}/rechazar`).set(auth(sa)).send({ reason: 'El monto no coincide' });
    expect(r.status).toBe(200);
    const colegioVe = await api().get('/api/suscripcion').set(auth(c.token));
    expect(colegioVe.body.pagos[0]).toMatchObject({ status: 'rechazado', reject_reason: 'El monto no coincide' });
  });
});

describe('panel del superadmin', () => {
  test('cambiar plan, extender prueba, suspender y reactivar quedan auditados', async () => {
    const c = await colegio({ trialDias: 2 });
    let r = await api().post(`/api/platform/suscripciones/colegios/${c.schoolId}/extender-prueba`).set(auth(sa)).send({ dias: 15 });
    expect(r.status).toBe(200);
    expect(Number((await one(`SELECT trial_ends_at - CURRENT_DATE AS d FROM subscriptions WHERE fk_school_id = $1`, [c.schoolId])).d)).toBe(17);

    const p = await plan({ modules: ['pagos'] });
    r = await api().put(`/api/platform/suscripciones/colegios/${c.schoolId}/plan`).set(auth(sa)).send({ fk_plan_id: p, billing_cycle: 'mensual', grace_days: 5 });
    expect(r.status).toBe(200);
    expect((await one(`SELECT status, fk_plan_id FROM subscriptions WHERE fk_school_id = $1`, [c.schoolId]))).toEqual({ status: 'activa', fk_plan_id: p });

    r = await api().post(`/api/platform/suscripciones/colegios/${c.schoolId}/suspender`).set(auth(sa)).send({ reason: 'Pedido del colegio' });
    expect(r.status).toBe(200);
    expect((await api().post('/api/level').set(auth(c.token)).send({ name: 'X' })).status).toBe(423);

    r = await api().post(`/api/platform/suscripciones/colegios/${c.schoolId}/reactivar`).set(auth(sa)).send({ reason: 'Acuerdo de pago' });
    expect(r.status).toBe(200);
    expect((await api().post('/api/level').set(auth(c.token)).send({ name: 'X' })).status).toBe(201);

    const acciones = (await db.query(`SELECT action FROM subscription_audit_log WHERE fk_school_id = $1`, [c.schoolId])).rows.map((x) => x.action);
    expect(acciones).toEqual(expect.arrayContaining(['prueba_extendida', 'plan_cambiado', 'suspendida', 'reactivada']));
  });

  test('el resumen trae MRR, deuda y el estado de cada colegio', async () => {
    const p = await plan({ pricing: 'por_alumno', price: '10.00' });
    const c = await colegio({ status: 'activa', planId: p });
    await alumnosActivos(c.schoolId, 4, { fecha: '2026-01-10' });
    await factura(c.schoolId, { amount: '40.00', dueOffset: 3 });
    const r = await api().get('/api/platform/suscripciones/resumen').set(auth(sa));
    expect(r.status).toBe(200);
    const fila = r.body.colegios.find((x) => x.school_id === c.schoolId);
    expect(fila).toMatchObject({ alumnos: 4, mrr: '40.00', deuda: '40.00', acceso: 'aviso', status: 'activa' });
    expect(Number(r.body.mrr)).toBeGreaterThanOrEqual(40);
  });

  test('planes: crear con módulos válidos y rechazar módulos inexistentes', async () => {
    const ok = await api().post('/api/platform/suscripciones/planes').set(auth(sa))
      .send({ name: `Básico ${Date.now()}`, pricing_type: 'por_alumno', price: '3.50', student_limit: 300, modules: ['pagos', 'libretas'] });
    expect(ok.status).toBe(201);
    const malo = await api().post('/api/platform/suscripciones/planes').set(auth(sa))
      .send({ name: `Malo ${Date.now()}`, pricing_type: 'fijo', price: '10', modules: ['ajedrez'] });
    expect(malo.status).toBe(400);
  });

  test('solo el superadmin entra al panel; un director recibe 403', async () => {
    const c = await colegio();
    expect((await api().get('/api/platform/suscripciones/resumen').set(auth(c.token))).status).toBe(403);
    expect((await api().post(`/api/platform/suscripciones/colegios/${c.schoolId}/extender-prueba`).set(auth(c.token)).send({ dias: 30 })).status).toBe(403);
  });

  test('la página del colegio exige colegio.editar y no ve facturas de otro colegio', async () => {
    const c = await colegio();
    const sinPermiso = await createUser({ schoolId: c.schoolId, permissions: ['estudiantes.ver'] });
    expect((await api().get('/api/suscripcion').set(auth(await tokenFor(sinPermiso)))).status).toBe(403);
    // Cualquier usuario ve el estado (para el aviso)
    expect((await api().get('/api/suscripcion/estado').set(auth(await tokenFor(sinPermiso)))).status).toBe(200);

    const otro = await colegio();
    const fOtro = await factura(otro.schoolId);
    const r = await api().post(`/api/suscripcion/facturas/${fOtro}/pagos?amount=1&method=yape&operation_number=Z${Date.now()}`)
      .set(auth(c.token)).set('Content-Type', 'image/png').send(PNG);
    expect(r.status).toBe(404);
  });
});
