import { api, auth, db, login, createSchool, createPerson, createUser } from './helpers.js';

const one = async (sql, params) => (await db.query(sql, params)).rows[0];
const tokenFor = async (u) => (await login(u)).token;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(64, 32)]);

afterAll(() => db.end());

let S, otroS, dirToken, secToken, docToken, padreToken, otroPadreToken;
let periodo, nivel, grado, seccion, matricula, pension, plan;
let hoy, hace60, hace30, en30;
let alumno, hermano, ajeno;

const addDays = (iso, n) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

const crearAlumno = async (nombre) =>
  (await one(`INSERT INTO student (fk_people_id) VALUES ($1) RETURNING id`, [await createPerson(S, nombre)])).id;

const matricular = (studentId, status = 'activo') =>
  api().post('/api/enrollment').set(auth(dirToken)).send({
    date: hoy, status, fk_school_id: S, fk_student_id: studentId, fk_academic_periods: periodo, fk_section_id: seccion,
  });

const cuenta = async (studentId, token = dirToken) => {
  const res = await api().get(`/api/pagos/cuenta/${studentId}`).set(auth(token));
  expect(res.status).toBe(200);
  return res.body;
};

beforeAll(async () => {
  hoy = (await one(`SELECT to_char(CURRENT_DATE, 'YYYY-MM-DD') AS d`)).d;
  hace60 = addDays(hoy, -60);
  hace30 = addDays(hoy, -30);
  en30 = addDays(hoy, 30);

  S = await createSchool();
  otroS = await createSchool();
  dirToken = await tokenFor(await createUser({ schoolId: S }));
  secToken = await tokenFor(await createUser({ schoolId: S, permissions: ['pagos.ver', 'pagos.crear', 'pagos.editar', 'cobros.ver', 'matriculas.crear'] }));
  docToken = await tokenFor(await createUser({ schoolId: S, permissions: ['estudiantes.ver', 'calificaciones.ver'] }));

  nivel = (await one(`INSERT INTO levels (name, fk_school_id) VALUES ('Primaria', $1) RETURNING id`, [S])).id;
  grado = (await one(`INSERT INTO degrees (name, fk_levels, fk_school_id) VALUES ('3.er grado', $1, $2) RETURNING id`, [nivel, S])).id;
  periodo = (await one(`INSERT INTO academic_periods (name, year, status, fk_school_id) VALUES ('Año 2026', 2026, 'Activo', $1) RETURNING id`, [S])).id;
  seccion = (await one(`INSERT INTO sections (name, fk_degrees, fk_academic_period_id, capacity, fk_school_id) VALUES ('A', $1, $2, 30, $3) RETURNING id`, [grado, periodo, S])).id;

  alumno = await crearAlumno('Ana Pagos');
  hermano = await crearAlumno('Beto Pagos');
  ajeno = await crearAlumno('Ciro Ajeno');

  // Apoderado de Ana y Beto; otro apoderado de Ciro
  const crearPadre = async (hijos) => {
    const u = await createUser({ schoolId: S, permissions: [] });
    await db.query(`UPDATE people SET phone = '51987654321' WHERE id = $1`, [u.peopleId]);
    const pa = (await one(`INSERT INTO parent (fk_people_id) VALUES ($1) RETURNING id`, [u.peopleId])).id;
    for (const h of hijos) await db.query(`INSERT INTO student_parent (fk_parent_id, fk_student_id) VALUES ($1, $2)`, [pa, h]);
    return tokenFor(u);
  };
  padreToken = await crearPadre([alumno, hermano]);
  otroPadreToken = await crearPadre([ajeno]);
});

describe('configuración de cobros', () => {
  test('conceptos, plan por grado y descuentos', async () => {
    const c1 = await api().post('/api/cobros/conceptos').set(auth(dirToken)).send({ name: 'Matrícula' });
    const c2 = await api().post('/api/cobros/conceptos').set(auth(dirToken)).send({ name: 'Pensión' });
    expect(c1.status).toBe(201);
    matricula = c1.body.id;
    pension = c2.body.id;
    expect((await api().post('/api/cobros/conceptos').set(auth(dirToken)).send({ name: 'pensión' })).status).toBe(409);

    // Plan del nivel (no debe usarse: hay uno del grado, más específico)
    const deNivel = await api().post('/api/cobros/planes').set(auth(dirToken)).send({
      name: 'Primaria 2026', fk_academic_period_id: periodo, fk_level_id: nivel,
      items: [{ fk_concept_id: pension, label: 'Pensión única', amount: '999.00', due_date: en30 }],
    });
    expect(deNivel.status).toBe(201);

    const res = await api().post('/api/cobros/planes').set(auth(dirToken)).send({
      name: '3.er grado 2026', fk_academic_period_id: periodo, fk_degree_id: grado,
      items: [
        { fk_concept_id: matricula, label: 'Matrícula 2026', amount: '300', due_date: hace60 },
        { fk_concept_id: pension, label: 'Pensión 1', amount: 350, due_date: hace30 },
        { fk_concept_id: pension, label: 'Pensión 2', amount: '350.00', due_date: en30 },
      ],
    });
    expect(res.status).toBe(201);
    plan = res.body.id;

    // Validaciones
    const malo = await api().post('/api/cobros/planes').set(auth(dirToken)).send({
      name: 'Ambos', fk_academic_period_id: periodo, fk_level_id: nivel, fk_degree_id: grado,
      items: [{ fk_concept_id: pension, label: 'X', amount: '1', due_date: hoy }],
    });
    expect(malo.body.error).toBe('Elige un nivel o un grado (solo uno)');
    const montoMalo = await api().post('/api/cobros/planes').set(auth(dirToken)).send({
      name: 'Monto', fk_academic_period_id: periodo, fk_degree_id: grado,
      items: [{ fk_concept_id: pension, label: 'X', amount: '12.345', due_date: hoy }],
    });
    expect(montoMalo.body.error).toBe('El monto debe ser un monto válido, por ejemplo 350.00');

    // Descuentos: 10 % solo en pensión (hermanos) y S/ 50 fijos en cualquier concepto
    const d1 = await api().post('/api/cobros/descuentos').set(auth(dirToken)).send({ name: 'Hermanos', type: 'porcentaje', value: 10, fk_concept_id: pension });
    const d2 = await api().post('/api/cobros/descuentos').set(auth(dirToken)).send({ name: 'Beca parcial', type: 'monto', value: '50' });
    expect(d1.status).toBe(201);
    expect((await api().post('/api/cobros/descuentos').set(auth(dirToken)).send({ name: 'Mal', type: 'porcentaje', value: 120 })).body.error)
      .toBe('El porcentaje no puede ser mayor que 100');
    // Beto tiene ambos descuentos en el periodo
    expect((await api().post(`/api/cobros/alumnos/${hermano}/descuentos`).set(auth(dirToken)).send({ fk_discount_id: d1.body.id, fk_academic_period_id: periodo })).status).toBe(201);
    expect((await api().post(`/api/cobros/alumnos/${hermano}/descuentos`).set(auth(dirToken)).send({ fk_discount_id: d2.body.id, fk_academic_period_id: periodo })).status).toBe(201);
  });
});

describe('generación de cargos', () => {
  test('al matricular se generan los cargos del plan del grado, con montos DECIMAL', async () => {
    const res = await matricular(alumno);
    expect(res.status).toBe(201);
    expect(res.body.cargos).toEqual({ creados: 3, plan: '3.er grado 2026', motivo: null });
    const { cargos, totales } = await cuenta(alumno);
    expect(cargos.map((c) => [c.label, c.amount, c.discount_amount, c.final_amount, c.estado])).toEqual([
      ['Matrícula 2026', '300.00', '0.00', '300.00', 'vencido'],
      ['Pensión 1', '350.00', '0.00', '350.00', 'vencido'],
      ['Pensión 2', '350.00', '0.00', '350.00', 'pendiente'],
    ]);
    expect(totales).toMatchObject({ cargado: '1000.00', pagado: '0.00', saldo: '1000.00', vencido: '650.00' });
  });

  test('aplica los descuentos del alumno (porcentaje por concepto y monto fijo)', async () => {
    await matricular(hermano);
    const { cargos } = await cuenta(hermano);
    expect(cargos.map((c) => [c.label, c.discount_amount, c.final_amount])).toEqual([
      ['Matrícula 2026', '50.00', '250.00'], // solo el fijo
      ['Pensión 1', '85.00', '265.00'], // 35 (10 %) + 50
      ['Pensión 2', '85.00', '265.00'],
    ]);
  });

  test('volver a generar no duplica, y el periodo completo informa cuántos se crearon', async () => {
    const r = await api().post('/api/pagos/cargos/generar').set(auth(dirToken)).send({ fk_academic_period_id: periodo });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ creados: 0, matriculas: 2 });
    expect((await cuenta(alumno)).cargos).toHaveLength(3);
  });

  test('quitar un descuento recalcula los cargos que aún no tienen pagos', async () => {
    const lista = (await api().get(`/api/cobros/alumnos/${hermano}/descuentos`).set(auth(dirToken))).body.data;
    const beca = lista.find((d) => d.name === 'Beca parcial');
    const res = await api().delete(`/api/cobros/alumnos/${hermano}/descuentos/${beca.id}`).set(auth(dirToken));
    expect(res.status).toBe(200);
    expect(res.body.cargos_actualizados).toBe(3);
    const { cargos } = await cuenta(hermano);
    expect(cargos.map((c) => c.final_amount)).toEqual(['300.00', '315.00', '315.00']);
  });

  test('un plan que ya generó cargos no cambia sus cuotas ni se elimina', async () => {
    const put = await api().put(`/api/cobros/planes/${plan}`).set(auth(dirToken)).send({
      name: '3.er grado 2026 (v2)', fk_academic_period_id: periodo, fk_degree_id: grado,
      items: [{ fk_concept_id: pension, label: 'Otra', amount: '1.00', due_date: hoy }],
    });
    expect(put.body.items_locked).toBe(true);
    const planes = (await api().get('/api/cobros/planes').set(auth(dirToken))).body.data;
    expect(planes.find((p) => p.id === plan).items).toHaveLength(3);
    expect((await api().delete(`/api/cobros/planes/${plan}`).set(auth(dirToken))).status).toBe(409);
    expect((await api().delete(`/api/cobros/conceptos/${pension}`).set(auth(dirToken))).status).toBe(409);
  });
});

describe('pagos en caja', () => {
  let pagoParcial;

  test('se aplica a las cuotas más antiguas primero y emite recibo correlativo', async () => {
    const res = await api().post('/api/pagos').set(auth(secToken)).send({ fk_student_id: alumno, amount: '400', method: 'efectivo' });
    expect(res.status).toBe(201);
    expect(res.body.receipt_number).toBe(1);
    expect(res.body.allocations).toEqual([
      { fk_charge_id: expect.any(Number), amount: '300.00' },
      { fk_charge_id: expect.any(Number), amount: '100.00' },
    ]);
    pagoParcial = res.body.id;
    const { cargos, totales } = await cuenta(alumno);
    expect(cargos.map((c) => [c.estado, c.paid, c.balance])).toEqual([
      ['pagado', '300.00', '0.00'],
      ['vencido', '100.00', '250.00'], // parcial y vencido: se muestra vencido
      ['pendiente', '0.00', '350.00'],
    ]);
    expect(cargos[1].status).toBe('parcial');
    expect(totales).toMatchObject({ pagado: '400.00', saldo: '600.00', vencido: '250.00' });
  });

  test('pago parcial con aplicación manual a la cuota elegida', async () => {
    const { cargos } = await cuenta(alumno);
    const res = await api().post('/api/pagos').set(auth(secToken)).send({
      fk_student_id: alumno, amount: '50.50', method: 'yape', operation_number: 'OP-1001',
      allocations: [{ fk_charge_id: cargos[2].id, amount: '50.50' }],
    });
    expect(res.status).toBe(201);
    expect(res.body.receipt_number).toBe(2);
    const despues = await cuenta(alumno);
    expect(despues.cargos[2]).toMatchObject({ status: 'parcial', balance: '299.50' });
    expect(despues.cargos[1].balance).toBe('250.00');
  });

  test('rechaza montos que no cuadran, que superan la deuda o sin nro. de operación', async () => {
    const { cargos } = await cuenta(alumno);
    let res = await api().post('/api/pagos').set(auth(secToken)).send({
      fk_student_id: alumno, amount: '100', method: 'efectivo', allocations: [{ fk_charge_id: cargos[1].id, amount: '90' }],
    });
    expect(res.body.error).toBe('Los montos aplicados (S/ 90.00) deben sumar el monto del pago (S/ 100.00)');
    res = await api().post('/api/pagos').set(auth(secToken)).send({ fk_student_id: alumno, amount: '5000', method: 'efectivo' });
    expect(res.body.error).toBe('El monto supera la deuda pendiente del estudiante (S/ 549.50)');
    res = await api().post('/api/pagos').set(auth(secToken)).send({ fk_student_id: alumno, amount: '10', method: 'plin' });
    expect(res.body.error).toBe('Escribe el número de operación');
    // Una cuota ya pagada no se puede elegir
    res = await api().post('/api/pagos').set(auth(secToken)).send({
      fk_student_id: alumno, amount: '10', method: 'efectivo', allocations: [{ fk_charge_id: cargos[0].id, amount: '10' }],
    });
    expect(res.body.error).toBe('Alguna de las cuotas elegidas no está pendiente para este estudiante');
    // El cliente no puede fijar saldos: un "paid" enviado se ignora
    expect((await cuenta(alumno)).totales.saldo).toBe('549.50');
  });

  test('número de operación duplicado: 409', async () => {
    const res = await api().post('/api/pagos').set(auth(secToken)).send({ fk_student_id: alumno, amount: '1', method: 'yape', operation_number: 'op-1001' });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('Ese número de operación ya fue registrado en otro pago');
  });

  test('anular: solo dirección; el saldo vuelve y queda en auditoría', async () => {
    let res = await api().post(`/api/pagos/${pagoParcial}/anular`).set(auth(secToken)).send({ reason: 'Error de digitación' });
    expect(res.status).toBe(403);
    res = await api().post(`/api/pagos/${pagoParcial}/anular`).set(auth(dirToken)).send({ reason: 'no' });
    expect(res.body.error).toBe('El motivo debe tener al menos 5 caracteres');
    res = await api().post(`/api/pagos/${pagoParcial}/anular`).set(auth(dirToken)).send({ reason: 'Billete falso detectado' });
    expect(res.status).toBe(200);
    const { cargos, pagos } = await cuenta(alumno);
    expect(cargos.map((c) => [c.status, c.balance])).toEqual([
      ['pendiente', '300.00'], ['pendiente', '350.00'], ['parcial', '299.50'],
    ]);
    expect(pagos.find((p) => p.id === pagoParcial)).toMatchObject({ status: 'anulado', void_reason: 'Billete falso detectado', receipt_number: 1 });
    const log = await one(`SELECT action, reason FROM payment_audit_log WHERE fk_payment_id = $1 AND action = 'pago_anulado'`, [pagoParcial]);
    expect(log).toEqual({ action: 'pago_anulado', reason: 'Billete falso detectado' });
    // Un pago anulado no se vuelve a anular, y nunca se borra
    expect((await api().post(`/api/pagos/${pagoParcial}/anular`).set(auth(dirToken)).send({ reason: 'Otra vez más' })).status).toBe(409);
    expect((await api().delete(`/api/pagos/${pagoParcial}`).set(auth(dirToken))).status).toBe(404);
    expect(await one(`SELECT COUNT(*)::int AS n FROM payment_allocations WHERE fk_payment_id = $1`, [pagoParcial])).toEqual({ n: 2 });
  });

  test('anular un cargo: no si tiene pagos aplicados; sí si no los tiene', async () => {
    const { cargos } = await cuenta(alumno);
    let res = await api().post(`/api/pagos/cargos/${cargos[2].id}/anular`).set(auth(dirToken)).send({ reason: 'Cuota mal generada' });
    expect(res.body.error).toBe('Este cargo tiene pagos aplicados. Anula primero esos pagos.');
    const manual = await api().post('/api/pagos/cargos').set(auth(secToken)).send({
      fk_student_id: alumno, fk_concept_id: matricula, label: 'Carnet', amount: '15', due_date: en30,
    });
    expect(manual.status).toBe(201);
    res = await api().post(`/api/pagos/cargos/${manual.body.id}/anular`).set(auth(dirToken)).send({ reason: 'Se cobró por error' });
    expect(res.status).toBe(200);
    const despues = await cuenta(alumno);
    expect(despues.cargos.find((c) => c.id === manual.body.id)).toMatchObject({ estado: 'anulado', balance: '0.00' });
    expect(despues.totales.saldo).toBe('949.50');
  });
});

describe('portal del apoderado y vouchers', () => {
  let pagoVoucher;

  const subir = (studentId, query, body = PNG, type = 'image/png', token = padreToken) =>
    api().post(`/api/apoderado/hijos/${studentId}/pagos`).query(query).set(auth(token)).set('Content-Type', type).send(body);

  test('ve el estado de cuenta de su hijo, no el de otros', async () => {
    const res = await api().get(`/api/apoderado/hijos/${alumno}/cuenta`).set(auth(padreToken));
    expect(res.status).toBe(200);
    expect(res.body.cargos.every((c) => c.status !== 'anulado')).toBe(true);
    expect((await api().get(`/api/apoderado/hijos/${ajeno}/cuenta`).set(auth(padreToken))).status).toBe(403);
    expect((await api().get(`/api/apoderado/hijos/${alumno}/cuenta`).set(auth(otroPadreToken))).status).toBe(403);
  });

  test('sube un voucher: queda por validar y no toca el saldo', async () => {
    const res = await subir(alumno, { amount: '300', method: 'yape', operation_number: 'YP-777' });
    expect(res.status).toBe(201);
    pagoVoucher = res.body.id;
    const c = await api().get(`/api/apoderado/hijos/${alumno}/cuenta`).set(auth(padreToken));
    expect(c.body.totales).toMatchObject({ saldo: '949.50', por_validar: '300.00' });
    expect(c.body.pagos[0]).toMatchObject({ status: 'por_validar', has_voucher: true, source: 'apoderado' });
    const v = await api().get(`/api/apoderado/hijos/${alumno}/pagos/${pagoVoucher}/voucher`).set(auth(padreToken));
    expect(v.status).toBe(200);
    expect(v.headers['content-type']).toBe('image/png');
  });

  test('rechaza archivos que no son imagen o PDF, duplicados y montos mayores a lo pendiente', async () => {
    let res = await subir(alumno, { amount: '10', method: 'yape', operation_number: 'YP-1' }, Buffer.from('<html>no es imagen</html>'), 'image/png');
    expect(res.body.error).toBe('El voucher debe ser una imagen PNG, JPG o WebP, o un PDF');
    res = await subir(alumno, { amount: '10', method: 'yape', operation_number: 'YP-1' }, Buffer.from('hola'), 'text/plain');
    expect(res.status).toBe(415);
    res = await subir(alumno, { amount: '10', method: 'yape', operation_number: 'yp-777' });
    expect(res.status).toBe(409);
    res = await subir(alumno, { amount: '10', method: 'efectivo', operation_number: 'X' });
    expect(res.body.error).toBe('Elige Yape, Plin o transferencia');
    res = await subir(alumno, { amount: '700', method: 'plin', operation_number: 'PL-1' });
    expect(res.body.error).toBe('El monto supera lo que queda por pagar (S/ 649.50, descontando los pagos por validar)');
    res = await subir(alumno, { amount: '10', method: 'plin', operation_number: 'PL-2' }, Buffer.alloc(2 * 1024 * 1024 + 10, 1), 'image/png');
    expect(res.status).toBe(413);
    // Un PDF sí se acepta
    res = await subir(hermano, { amount: '20', method: 'transferencia', operation_number: 'TR-55' }, PDF, 'application/pdf');
    expect(res.status).toBe(201);
  });

  test('secretaría aprueba: se aplica a lo más antiguo y se emite el recibo', async () => {
    const pendientes = (await api().get('/api/pagos?status=por_validar').set(auth(secToken))).body.data;
    expect(pendientes.map((p) => p.id)).toContain(pagoVoucher);
    const voucher = await api().get(`/api/pagos/${pagoVoucher}/voucher`).set(auth(secToken));
    expect(voucher.status).toBe(200);
    const res = await api().post(`/api/pagos/${pagoVoucher}/aprobar`).set(auth(secToken)).send({});
    expect(res.status).toBe(200);
    expect(res.body.receipt_number).toBe(3);
    const c = await cuenta(alumno);
    expect(c.cargos[0]).toMatchObject({ status: 'pagado', balance: '0.00' });
    expect((await api().post(`/api/pagos/${pagoVoucher}/aprobar`).set(auth(secToken)).send({})).status).toBe(409);
  });

  test('recibo: el apoderado lo ve; el personal recibe el enlace wa.me', async () => {
    const padre = await api().get(`/api/apoderado/hijos/${alumno}/recibos/${pagoVoucher}`).set(auth(padreToken));
    expect(padre.status).toBe(200);
    expect(padre.body.data).toMatchObject({ code: 'R-000003', amount: '300.00', student_name: 'Ana Pagos' });
    expect(padre.body.data.detalle).toEqual([{ label: 'Matrícula 2026', concept_name: 'Matrícula', amount: '300.00' }]);
    const staff = await api().get(`/api/pagos/${pagoVoucher}/recibo`).set(auth(secToken));
    expect(staff.body.whatsapp[0].url).toMatch(/^https:\/\/wa\.me\/51987654321\?text=.*R-000003/);
    expect((await api().get(`/api/apoderado/hijos/${ajeno}/recibos/${pagoVoucher}`).set(auth(otroPadreToken))).status).toBe(404);
  });

  test('rechazo con motivo; el apoderado lo ve y puede reenviar el mismo número', async () => {
    const sub = await subir(alumno, { amount: '100', method: 'plin', operation_number: 'PL-900' });
    expect(sub.status).toBe(201);
    let res = await api().post(`/api/pagos/${sub.body.id}/rechazar`).set(auth(secToken)).send({ reason: 'El voucher no se lee' });
    expect(res.status).toBe(200);
    const c = await api().get(`/api/apoderado/hijos/${alumno}/cuenta`).set(auth(padreToken));
    expect(c.body.pagos.find((p) => p.id === sub.body.id)).toMatchObject({ status: 'rechazado', reject_reason: 'El voucher no se lee' });
    res = await subir(alumno, { amount: '100', method: 'plin', operation_number: 'PL-900' });
    expect(res.status).toBe(201);
  });
});

describe('mora, reportes y permisos', () => {
  test('mora por día con tope, solo en cuotas vencidas tras los días de gracia', async () => {
    let res = await api().put('/api/pagos/config').set(auth(secToken)).send({ late_fee_enabled: true, late_fee_type: 'por_dia', late_fee_amount: '1', late_fee_cap: '0', grace_days: 5 });
    expect(res.body.error).toBe('Indica el tope máximo de la mora');
    res = await api().put('/api/pagos/config').set(auth(secToken)).send({ late_fee_enabled: true, late_fee_type: 'por_dia', late_fee_amount: '1.50', late_fee_cap: '30', grace_days: 5 });
    expect(res.status).toBe(200);
    const { cargos } = await cuenta(alumno);
    // Pensión 1 venció hace 30 días: 25 días × 1.50 = 37.50 → tope 30
    expect(cargos[1]).toMatchObject({ late_fee: '30.00', balance: '380.00' });
    expect(cargos[2].late_fee).toBe('0.00'); // aún no vence
    expect(cargos[0].late_fee).toBe('0.00'); // ya pagada
    await api().put('/api/pagos/config').set(auth(dirToken)).send({ late_fee_enabled: false, late_fee_type: 'fijo_unico', late_fee_amount: 0, late_fee_cap: 0, grace_days: 0 });
  });

  test('morosos por sección, caja del día y recordatorios con WhatsApp', async () => {
    const morosos = (await api().get(`/api/pagos/reportes/morosos?section=${seccion}`).set(auth(secToken))).body.data;
    const ana = morosos.find((m) => m.student_id === alumno);
    expect(ana).toMatchObject({ section_label: '3.er grado A', cuotas_vencidas: 1, deuda_vencida: '380.00' });

    const caja = (await api().get('/api/pagos/reportes/caja').set(auth(secToken))).body;
    expect(caja.por_metodo.find((m) => m.method === 'yape').total).toBe('350.50'); // 50.50 en caja + 300 aprobado
    expect(caja.por_metodo.find((m) => m.method === 'efectivo').total).toBe('0.00'); // el de efectivo se anuló
    expect(caja.pagos.some((p) => p.status === 'anulado')).toBe(true);

    const rec = (await api().get('/api/pagos/reportes/recordatorios?dias=40').set(auth(secToken))).body.data;
    const vencida = rec.find((r) => r.student_id === alumno && r.estado === 'vencida');
    const porVencer = rec.find((r) => r.student_id === alumno && r.estado === 'por_vencer');
    expect(vencida.parents[0].url).toMatch(/^https:\/\/wa\.me\/51987654321\?text=/);
    expect(decodeURIComponent(vencida.parents[0].url)).toContain('venció el');
    expect(decodeURIComponent(porVencer.parents[0].url)).toContain('vence el');
  });

  test('sin permisos de pagos no se ve nada; el apoderado no usa las rutas del personal', async () => {
    for (const path of ['/api/pagos', `/api/pagos/cuenta/${alumno}`, '/api/pagos/reportes/morosos', '/api/cobros/conceptos']) {
      expect((await api().get(path).set(auth(docToken))).status).toBe(403);
      expect((await api().get(path).set(auth(padreToken))).status).toBe(403);
    }
    // Secretaría solo ve la configuración de cobros
    expect((await api().get('/api/cobros/planes').set(auth(secToken))).status).toBe(200);
    expect((await api().post('/api/cobros/conceptos').set(auth(secToken)).send({ name: 'Ciclo' })).status).toBe(403);
  });

  test('otro colegio no ve ni toca nada', async () => {
    const ajenoToken = await tokenFor(await createUser({ schoolId: otroS }));
    expect((await api().get(`/api/pagos/cuenta/${alumno}`).set(auth(ajenoToken))).status).toBe(404);
    const pago = (await api().get('/api/pagos?status=aprobado').set(auth(dirToken))).body.data[0];
    expect((await api().post(`/api/pagos/${pago.id}/anular`).set(auth(ajenoToken)).send({ reason: 'Intento ajeno' })).status).toBe(404);
    expect((await api().get(`/api/pagos/${pago.id}/voucher`).set(auth(ajenoToken))).status).toBe(404);
    expect((await api().post('/api/pagos').set(auth(ajenoToken)).send({ fk_student_id: alumno, amount: '1', method: 'efectivo' })).status).toBe(400);
    expect((await api().get('/api/pagos').set(auth(ajenoToken))).body.data).toEqual([]);
  });

  test('las notas y libretas no se bloquean por deuda', async () => {
    const res = await api().get(`/api/apoderado/hijos/${alumno}/libreta`).set(auth(padreToken));
    expect(res.status).toBe(200);
  });

  test('roles base: secretaría registra y valida pero no anula; docente sin pagos', async () => {
    const { ROLE_TEMPLATES } = await import('../utils/roleTemplates.js');
    const de = (n) => ROLE_TEMPLATES.find((t) => t.name === n).includes;
    expect(['pagos.ver', 'pagos.crear', 'pagos.editar', 'cobros.ver'].every(de('Administrativo'))).toBe(true);
    expect(de('Administrativo')('pagos.eliminar')).toBe(false);
    expect(de('Administrativo')('cobros.crear')).toBe(false);
    expect(de('Docente')('pagos.ver')).toBe(false);
    expect(de('Docente')('cobros.ver')).toBe(false);
    expect(de('Docente')('estudiantes.ver')).toBe(true);
  });
});
