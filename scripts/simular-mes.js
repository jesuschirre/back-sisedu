// Simulación de un mes de uso en un colegio de demostración aparte (no toca los demás colegios).
//
//   npm run simular-mes                → crea «Colegio Demo (simulación)» con datos del 23/11/2026 al 22/12/2026
//   npm run simular-mes -- --reiniciar → lo borra y lo vuelve a crear
//   npm run simular-mes -- --borrar    → borra el colegio demo y todo lo que creó la simulación
//
// Todo se hace en una sola transacción: si algo falla, no queda nada a medias.
// Los datos son ficticios (nombres, DNI y celulares inventados; correos @colegiodemo.test).
import 'dotenv/config';
import crypto from 'node:crypto';
import { db } from '../config/db.js';
import { hashPassword } from '../utils/password.js';
import { applyRoleTemplates } from '../utils/roleTemplates.js';
import {
  applyPayment, audit, generateChargesForEnrollment, getSettings, issueReceipt, refreshLateFees,
} from '../utils/pagos.js';
import { generarFacturas, recalcularFactura } from '../utils/suscripciones.js';

const SLUG = 'colegio-demo-simulacion';
const NOMBRE = 'Colegio Demo (simulación)';
const DOMINIO = 'colegiodemo.test';
const PLAN_DEMO = 'Plan demo (simulación)';
const DESDE = '2026-11-23';
const HASTA = '2026-12-22';
const FERIADOS = new Set(['2026-12-08']); // Inmaculada Concepción

const args = new Set(process.argv.slice(2));

// ─── Azar reproducible ───────────────────────────────────────────────────────
let semilla = 20261222;
const rnd = () => {
  semilla = (semilla + 0x6D2B79F5) | 0;
  let t = Math.imul(semilla ^ (semilla >>> 15), 1 | semilla);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const entre = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const uno = (lista) => lista[Math.floor(rnd() * lista.length)];
const normal = (media, sd) => media + sd * Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd());
const nota = (v) => Math.max(0, Math.min(20, Math.round(v * 2) / 2));

const NOMBRES_F = ['María', 'Lucía', 'Valentina', 'Camila', 'Sofía', 'Ximena', 'Daniela', 'Fernanda', 'Alessia', 'Mía', 'Valeria', 'Ariana', 'Luana', 'Isabella', 'Romina', 'Fátima', 'Antonella', 'Nicole', 'Zoe', 'Renata'];
const NOMBRES_M = ['Mateo', 'Santiago', 'Thiago', 'Sebastián', 'Diego', 'Gael', 'Adrián', 'Joaquín', 'Leonardo', 'Rodrigo', 'Bruno', 'Fabián', 'Gabriel', 'Lucas', 'Matías', 'Dylan', 'Alonso', 'Piero', 'Iker', 'Emilio'];
const ADULTOS_F = ['Rosa', 'Carmen', 'Julia', 'Patricia', 'Elena', 'Gladys', 'Marisol', 'Liliana', 'Roxana', 'Milagros', 'Silvia', 'Pilar'];
const ADULTOS_M = ['Jorge', 'Luis', 'Carlos', 'Miguel', 'César', 'Raúl', 'Víctor', 'Javier', 'Óscar', 'Walter', 'Hugo', 'Manuel'];
const APELLIDOS = ['Quispe', 'Flores', 'Sánchez', 'Rodríguez', 'García', 'Huamán', 'Mamani', 'Rojas', 'Chávez', 'Torres', 'Ramírez', 'Vargas', 'Mendoza', 'Castillo', 'Díaz', 'Espinoza', 'Paredes', 'Salazar', 'Gutiérrez', 'Ccori', 'Ticona', 'Apaza', 'Cárdenas', 'Villanueva'];

const iso = (d) => d.toISOString().slice(0, 10);
const diasHabiles = () => {
  const out = [];
  for (let d = new Date(`${DESDE}T12:00:00Z`); iso(d) <= HASTA; d.setUTCDate(d.getUTCDate() + 1)) {
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6 && !FERIADOS.has(iso(d))) out.push(iso(d));
  }
  return out;
};

// Inserta muchas filas con un solo viaje a la base (unnest por columna)
async function masivo(client, tabla, columnas, tipos, filas) {
  for (let i = 0; i < filas.length; i += 2000) {
    const lote = filas.slice(i, i + 2000);
    const arrays = columnas.map((_, c) => lote.map((f) => f[c]));
    const sel = tipos.map((t, c) => `$${c + 1}::${t}[]`).join(', ');
    await client.query(`INSERT INTO ${tabla} (${columnas.map((c) => `"${c}"`).join(', ')}) SELECT * FROM unnest(${sel})`, arrays);
  }
}

// ─── Borrado ─────────────────────────────────────────────────────────────────
async function borrar(client) {
  const school = (await client.query(`SELECT id FROM school WHERE slug = $1`, [SLUG])).rows[0];
  if (!school) return false;
  const S = school.id;
  const users = (await client.query(
    `SELECT u.id FROM users u JOIN people p ON p.id = u.fk_people_id WHERE p.fk_school_id = $1`, [S],
  )).rows.map((r) => r.id);
  const q = (sql, p = [S]) => client.query(sql, p);
  await q(`DELETE FROM subscription_audit_log WHERE fk_school_id = $1`);
  await q(`DELETE FROM platform_payments WHERE fk_school_id = $1`);
  await q(`DELETE FROM platform_invoices WHERE fk_school_id = $1`);
  await q(`DELETE FROM subscriptions WHERE fk_school_id = $1`);
  await q(`DELETE FROM payment_audit_log WHERE fk_school_id = $1`);
  await q(`DELETE FROM receipts WHERE fk_school_id = $1`);
  await q(`DELETE FROM payment_allocations WHERE fk_payment_id IN (SELECT id FROM payments WHERE fk_school_id = $1)`);
  await q(`DELETE FROM payments WHERE fk_school_id = $1`);
  await q(`DELETE FROM charges WHERE fk_school_id = $1`);
  await q(`DELETE FROM student_discounts WHERE fk_school_id = $1`);
  await q(`DELETE FROM discounts WHERE fk_school_id = $1`);
  await q(`DELETE FROM payment_plans WHERE fk_school_id = $1`); // los ítems caen en cascada
  await q(`DELETE FROM fee_concepts WHERE fk_school_id = $1`);
  await q(`DELETE FROM school_payment_settings WHERE fk_school_id = $1`);
  await q(`DELETE FROM announcements WHERE fk_school_id = $1`);
  await q(`DELETE FROM asistencias WHERE fk_school_id = $1`);
  await q(`DELETE FROM calificaciones WHERE fk_school_id = $1`);
  await q(`DELETE FROM periodos_evaluacion WHERE fk_school_id = $1`);
  await q(`DELETE FROM enrollment WHERE fk_school_id = $1`);
  await q(`DELETE FROM teacher_subjects WHERE fk_school_id = $1`);
  await q(`DELETE FROM sections WHERE fk_school_id = $1`);
  await q(`DELETE FROM student_parent WHERE fk_student_id IN (SELECT s.id FROM student s JOIN people p ON p.id = s.fk_people_id WHERE p.fk_school_id = $1)`);
  if (users.length) {
    await client.query(`DELETE FROM auth_audit_log WHERE fk_user_id = ANY($1::int[])`, [users]);
    await client.query(`DELETE FROM auth_tokens WHERE fk_user_id = ANY($1::int[]) OR created_by = ANY($1::int[])`, [users]);
    await client.query(`DELETE FROM refresh_tokens WHERE fk_user_id = ANY($1::int[])`, [users]);
  }
  await q(`DELETE FROM auth_audit_log WHERE fk_school_id = $1`);
  await q(`DELETE FROM extra_user_permission WHERE fk_school_id = $1`);
  await q(`DELETE FROM user_rol WHERE fk_school_id = $1`);
  await q(`DELETE FROM rol_permission WHERE fk_school_id = $1`);
  await q(`DELETE FROM rol WHERE fk_school_id = $1`);
  if (users.length) await client.query(`DELETE FROM users WHERE id = ANY($1::int[])`, [users]);
  for (const t of ['student', 'teacher', 'parent', 'staff']) {
    await q(`DELETE FROM ${t} WHERE fk_people_id IN (SELECT id FROM people WHERE fk_school_id = $1)`);
  }
  await q(`DELETE FROM people WHERE fk_school_id = $1`);
  await q(`DELETE FROM courses WHERE fk_school_id = $1`);
  await q(`DELETE FROM degrees WHERE fk_school_id = $1`);
  await q(`DELETE FROM levels WHERE fk_school_id = $1`);
  await q(`DELETE FROM academic_periods WHERE fk_school_id = $1`);
  await q(`DELETE FROM school WHERE id = $1`);
  await client.query(`DELETE FROM plans WHERE name = $1 AND NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.fk_plan_id = plans.id)
                        AND NOT EXISTS (SELECT 1 FROM platform_invoices i WHERE i.fk_plan_id = plans.id)`, [PLAN_DEMO]);
  return true;
}

// ─── Simulación ──────────────────────────────────────────────────────────────
async function simular(client) {
  const one = async (sql, p) => (await client.query(sql, p)).rows[0];
  const S = (await one(
    `INSERT INTO school (name, slug, contact_email, primary_color, created_at) VALUES ($1, $2, $3, '#0F5C6E', '2026-02-15') RETURNING id`,
    [NOMBRE, SLUG, `contacto@${DOMINIO}`],
  )).id;
  const { roles } = await applyRoleTemplates(client, S);

  // DNI y celulares inventados que no choquen con los existentes (el DNI es único en toda la base)
  const usados = new Set((await client.query(`SELECT dni FROM people`)).rows.map((r) => r.dni));
  const nuevoDni = () => {
    let d;
    do { d = String(entre(70000000, 79999999)); } while (usados.has(d));
    usados.add(d);
    return d;
  };
  const celular = () => `9${entre(10000000, 99999999)}`;
  const persona = async (name, { email = null, phone = null, address = null } = {}) => (await one(
    `INSERT INTO people (name, dni, email, phone, address, fk_school_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [name, nuevoDni(), email, phone, address, S],
  )).id;

  // Cuentas de acceso (una contraseña común, solo para la demo)
  const clave = `Demo-${crypto.randomBytes(6).toString('base64url')}`;
  const hash = await hashPassword(clave);
  const cuentas = [];
  const cuenta = async (peopleId, usuario, correo, rol, etiqueta) => {
    const id = (await one(
      `INSERT INTO users (username, password_hash, state, fk_people_id, email, email_verified_at, password_changed_at, created_at)
       VALUES ($1, $2, 'activo', $3, $4, '2026-02-20', '2026-02-20', '2026-02-20') RETURNING id`,
      [usuario, hash, peopleId, correo],
    )).id;
    await client.query(`INSERT INTO user_rol (fk_user_id, fk_rol_id, fk_school_id) VALUES ($1, $2, $3)`, [id, roles[rol], S]);
    cuentas.push({ etiqueta, correo });
    return id;
  };

  // Dirección y secretaría
  const pDir = await persona('Rosa Elena Paredes Vargas', { email: `direccion@${DOMINIO}`, phone: celular() });
  await client.query(`INSERT INTO staff (fk_people_id, position) VALUES ($1, 'Directora')`, [pDir]);
  const director = await cuenta(pDir, 'demo.direccion', `direccion@${DOMINIO}`, 'director', 'Directora');
  const pSec = await persona('Carmen Julia Rojas Huamán', { email: `secretaria@${DOMINIO}`, phone: celular() });
  await client.query(`INSERT INTO staff (fk_people_id, position) VALUES ($1, 'Secretaría')`, [pSec]);
  const secretaria = await cuenta(pSec, 'demo.secretaria', `secretaria@${DOMINIO}`, 'administrativo', 'Secretaría (caja y matrículas)');

  // Estructura académica
  const periodo = (await one(
    `INSERT INTO academic_periods (name, start_date, end_date, status, year, fk_school_id) VALUES ('Año escolar 2026', '2026-03-02', '2026-12-22', 'Activo', 2026, $1) RETURNING id`, [S],
  )).id;
  const bimestres = [];
  for (const [a, b] of [['2026-03-02', '2026-05-08'], ['2026-05-18', '2026-07-24'], ['2026-08-10', '2026-10-09'], ['2026-10-19', '2026-12-22']]) {
    bimestres.push((await one(
      `INSERT INTO periodos_evaluacion (tipo, start_date, end_date, fk_academic_period_id, fk_school_id) VALUES ('bimestre', $1, $2, $3, $4) RETURNING id`, [a, b, periodo, S],
    )).id);
  }
  const nivel = (await one(`INSERT INTO levels (name, fk_school_id) VALUES ('Primaria', $1) RETURNING id`, [S])).id;
  const cursos = {};
  for (const c of ['Matemática', 'Comunicación', 'Personal Social', 'Ciencia y Tecnología', 'Inglés', 'Educación Física']) {
    cursos[c] = (await one(`INSERT INTO courses (name, fk_school_id) VALUES ($1, $2) RETURNING id`, [c, S])).id;
  }

  // Docentes: un tutor por grado + especialistas
  const docente = async (nombre, especialidad, correo = null) => {
    const p = await persona(nombre, { email: correo, phone: celular() });
    const t = (await one(`INSERT INTO teacher (hiring_date, specialty, state, fk_people_id) VALUES ('2026-02-23', $1, 'activo', $2) RETURNING id`, [especialidad, p])).id;
    return { p, t, nombre };
  };
  const tutores = [
    await docente('Julio César Mendoza Torres', 'Educación Primaria', `docente1@${DOMINIO}`),
    await docente('Patricia Liliana Castillo Díaz', 'Educación Primaria', `docente2@${DOMINIO}`),
    await docente('Walter Hugo Salazar Apaza', 'Educación Primaria'),
  ];
  const especialistas = {
    'Ciencia y Tecnología': await docente('Milagros Espinoza Ticona', 'Ciencia y Tecnología'),
    Inglés: await docente('Óscar Villanueva Ccori', 'Inglés'),
    'Educación Física': await docente('Raúl Gutiérrez Cárdenas', 'Educación Física'),
  };
  await cuenta(tutores[0].p, 'demo.docente1', `docente1@${DOMINIO}`, 'docente', `Docente tutor de 1.er grado (${tutores[0].nombre})`);
  await cuenta(tutores[1].p, 'demo.docente2', `docente2@${DOMINIO}`, 'docente', `Docente tutora de 2.º grado (${tutores[1].nombre})`);

  const secciones = [];
  for (const [i, grado] of ['1.er grado', '2.º grado', '3.er grado'].entries()) {
    const g = (await one(`INSERT INTO degrees (name, fk_levels, fk_school_id) VALUES ($1, $2, $3) RETURNING id`, [grado, nivel, S])).id;
    const sec = (await one(
      `INSERT INTO sections (name, fk_degrees, fk_academic_period_id, capacity, fk_tutor_id, fk_school_id) VALUES ('A', $1, $2, 22, $3, $4) RETURNING id`,
      [g, periodo, tutores[i].t, S],
    )).id;
    for (const c of ['Matemática', 'Comunicación', 'Personal Social']) {
      await client.query(`INSERT INTO teacher_subjects (teacher_id, course_id, section_id, fk_school_id) VALUES ($1, $2, $3, $4)`, [tutores[i].t, cursos[c], sec, S]);
    }
    for (const [c, d] of Object.entries(especialistas)) {
      await client.query(`INSERT INTO teacher_subjects (teacher_id, course_id, section_id, fk_school_id) VALUES ($1, $2, $3, $4)`, [d.t, cursos[c], sec, S]);
    }
    secciones.push({ id: sec, grado, degree: g });
  }

  // Cobros: matrícula + 10 pensiones, descuentos por hermanos y becas, mora por día con tope
  const cMat = (await one(`INSERT INTO fee_concepts (fk_school_id, name) VALUES ($1, 'Matrícula') RETURNING id`, [S])).id;
  const cPen = (await one(`INSERT INTO fee_concepts (fk_school_id, name) VALUES ($1, 'Pensión') RETURNING id`, [S])).id;
  await client.query(`INSERT INTO fee_concepts (fk_school_id, name) VALUES ($1, 'Cuota de ingreso'), ($1, 'Actividades')`, [S]);
  const planPagos = (await one(
    `INSERT INTO payment_plans (fk_school_id, name, fk_academic_period_id, fk_level_id) VALUES ($1, 'Primaria 2026', $2, $3) RETURNING id`, [S, periodo, nivel],
  )).id;
  await client.query(`INSERT INTO payment_plan_items (fk_plan_id, fk_concept_id, label, amount, due_date, "order") VALUES ($1, $2, 'Matrícula 2026', 300, '2026-03-02', 0)`, [planPagos, cMat]);
  const MESES = ['Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Setiembre', 'Octubre', 'Noviembre', 'Diciembre'];
  for (const [i, mes] of MESES.entries()) {
    const fin = iso(new Date(Date.UTC(2026, 3 + i, 0)));
    await client.query(`INSERT INTO payment_plan_items (fk_plan_id, fk_concept_id, label, amount, due_date, "order") VALUES ($1, $2, $3, 350, $4, $5)`,
      [planPagos, cPen, `Pensión ${mes}`, fin, i + 1]);
  }
  const dHerm = (await one(`INSERT INTO discounts (fk_school_id, name, type, value, fk_concept_id) VALUES ($1, 'Hermanos', 'porcentaje', 10, $2) RETURNING id`, [S, cPen])).id;
  const dBeca = (await one(`INSERT INTO discounts (fk_school_id, name, type, value, fk_concept_id) VALUES ($1, 'Beca 50 %', 'porcentaje', 50, $2) RETURNING id`, [S, cPen])).id;
  await client.query(`INSERT INTO discounts (fk_school_id, name, type, value, fk_concept_id) VALUES ($1, 'Pronto pago', 'monto', 20, $2)`, [S, cPen]);
  await getSettings(client, S);
  await client.query(
    `UPDATE school_payment_settings SET late_fee_enabled = true, late_fee_type = 'por_dia', late_fee_amount = 1.00, late_fee_cap = 30.00, grace_days = 5 WHERE fk_school_id = $1`, [S],
  );

  // Familias y estudiantes: 20 por sección, algunos hermanos en grados distintos
  const estudiantes = [];
  const familias = [];
  const nuevaFamilia = async (apellido1, apellido2) => {
    const mujer = rnd() < 0.7;
    const nombre = `${uno(mujer ? ADULTOS_F : ADULTOS_M)} ${apellido1} ${apellido2}`;
    const p = await persona(nombre, { phone: celular(), address: `Jr. ${uno(['Los Olivos', 'Las Palmeras', 'San Martín', 'Grau', 'Bolognesi', 'Junín'])} ${entre(100, 999)}` });
    const parent = (await one(`INSERT INTO parent (occupation, fk_people_id) VALUES ($1, $2) RETURNING id`, [uno(['Comerciante', 'Docente', 'Enfermera', 'Contador', 'Mecánico', 'Ama de casa', 'Ingeniero', 'Chofer']), p])).id;
    const f = { parent, p, apellido1, apellido2, nombre, hijos: [] };
    familias.push(f);
    return f;
  };
  for (const [si, sec] of secciones.entries()) {
    for (let k = 0; k < 20; k += 1) {
      // Un 15 % de los alumnos de 2.º y 3.º es hermano de alguien de un grado anterior
      let fam = si > 0 && rnd() < 0.15 ? uno(familias.filter((f) => f.hijos.length === 1)) : null;
      if (!fam) fam = await nuevaFamilia(uno(APELLIDOS), uno(APELLIDOS));
      const mujer = rnd() < 0.5;
      const nombre = `${uno(mujer ? NOMBRES_F : NOMBRES_M)} ${fam.apellido1} ${fam.apellido2}`;
      const p = await persona(nombre);
      const st = (await one(`INSERT INTO student (start_date, state, fk_people_id) VALUES ('2026-03-02', 'activo', $1) RETURNING id`, [p])).id;
      await client.query(`INSERT INTO student_parent (fk_parent_id, fk_student_id) VALUES ($1, $2)`, [fam.parent, st]);
      const e = { id: st, nombre, seccion: sec, fam, habilidad: normal(14, 2.3), faltón: rnd() < 0.06, pagaHasta: '2026-10-31' };
      fam.hijos.push(e);
      estudiantes.push(e);
    }
  }
  // Pago de pensiones: la mayoría al día; algunos morosos desde agosto o setiembre
  for (const e of estudiantes) {
    const r = rnd();
    if (r < 0.07) e.pagaHasta = '2026-08-31';
    else if (r < 0.15) e.pagaHasta = '2026-09-30';
  }
  // Descuentos: hermanos (al segundo hijo) y dos becas
  for (const f of familias.filter((x) => x.hijos.length > 1)) {
    await client.query(`INSERT INTO student_discounts (fk_school_id, fk_student_id, fk_discount_id, fk_academic_period_id, created_by) VALUES ($1, $2, $3, $4, $5)`,
      [S, f.hijos[1].id, dHerm, periodo, director]);
  }
  for (const e of [estudiantes[5], estudiantes[33]]) {
    await client.query(`INSERT INTO student_discounts (fk_school_id, fk_student_id, fk_discount_id, fk_academic_period_id, created_by) VALUES ($1, $2, $3, $4, $5)`,
      [S, e.id, dBeca, periodo, director]);
  }

  // Matrículas (generan las cuotas del año con el plan y los descuentos)
  for (const e of estudiantes) {
    e.matricula = (await one(
      `INSERT INTO enrollment (date, status, fk_school_id, fk_student_id, fk_academic_periods, fk_section_id) VALUES ($1, 'activo', $2, $3, $4, $5) RETURNING id`,
      [`2026-02-${String(entre(16, 27)).padStart(2, '0')}`, S, e.id, periodo, e.seccion.id],
    )).id;
    await generateChargesForEnrollment(client, { schoolId: S, enrollmentId: e.matricula, userId: secretaria });
  }
  // Un alumno retirado a mitad de año (sin cuotas pendientes)
  {
    const fam = await nuevaFamilia('Ramírez', 'Flores');
    const p = await persona('Bruno Ramírez Flores');
    const st = (await one(`INSERT INTO student (start_date, state, fk_people_id) VALUES ('2026-03-02', 'retirado', $1) RETURNING id`, [p])).id;
    await client.query(`INSERT INTO student_parent (fk_parent_id, fk_student_id) VALUES ($1, $2)`, [fam.parent, st]);
    await client.query(`INSERT INTO enrollment (date, status, fk_school_id, fk_student_id, fk_academic_periods, fk_section_id) VALUES ('2026-02-20', 'retirado', $1, $2, $3, $4)`,
      [S, st, periodo, secciones[1].id]);
  }

  // Cuentas de dos apoderados: uno con dos hijos (si hay hermanos) y uno con un hijo moroso
  const famHermanos = familias.find((f) => f.hijos.length > 1) ?? familias[0];
  await client.query(`UPDATE people SET email = $1 WHERE id = $2`, [`apoderado1@${DOMINIO}`, famHermanos.p]);
  await cuenta(famHermanos.p, 'demo.apoderado1', `apoderado1@${DOMINIO}`, 'apoderado', `Apoderado de ${famHermanos.hijos.map((h) => h.nombre.split(' ')[0]).join(' y ')} (${famHermanos.nombre})`);
  const moroso = estudiantes.find((e) => e.pagaHasta === '2026-08-31' && e.fam !== famHermanos && e.fam.hijos.length === 1) ?? estudiantes.find((e) => e.fam !== famHermanos);
  moroso.pagaHasta = '2026-08-31';
  // Las cuentas de demostración muestran casos típicos: hijos con notas normales
  for (const h of famHermanos.hijos) h.habilidad = 15 + rnd() * 2;
  moroso.habilidad = 12.5;
  await client.query(`UPDATE people SET email = $1 WHERE id = $2`, [`apoderado2@${DOMINIO}`, moroso.fam.p]);
  await cuenta(moroso.fam.p, 'demo.apoderado2', `apoderado2@${DOMINIO}`, 'apoderado', `Apoderado de ${moroso.nombre.split(' ')[0]}, con pensiones atrasadas (${moroso.fam.nombre})`);

  // Pagos de meses anteriores (marzo a octubre), en bloque: uno por cuota, pagado cerca del vencimiento
  const metodos = ['efectivo', 'efectivo', 'yape', 'transferencia', 'plin'];
  await client.query(`CREATE TEMP TABLE sim_hist ON COMMIT DROP AS
    SELECT nextval(pg_get_serial_sequence('payments', 'id'))::int AS pid, c.id AS cid, c.fk_student_id AS sid, c.final_amount AS amt,
           (c.due_date - (floor(random() * 9))::int) AS paid,
           ($3::text[])[1 + floor(random() * 5)::int] AS method
      FROM charges c JOIN unnest($1::int[], $2::date[]) AS h(sid, hasta) ON h.sid = c.fk_student_id
     WHERE c.fk_school_id = $4 AND c.due_date <= h.hasta AND c.final_amount > 0`,
  [estudiantes.map((e) => e.id), estudiantes.map((e) => e.pagaHasta), metodos, S]);
  await client.query(`INSERT INTO payments (id, fk_school_id, fk_student_id, amount, method, operation_number, paid_at, status, source, registered_by, validated_by, validated_at, created_at)
    SELECT pid, $1, sid, amt, method, CASE WHEN method = 'efectivo' THEN NULL ELSE 'H' || lpad(pid::text, 8, '0') END, paid, 'aprobado', 'caja', $2, $2, paid, paid FROM sim_hist`, [S, secretaria]);
  await client.query(`INSERT INTO payment_allocations (fk_payment_id, fk_charge_id, amount) SELECT pid, cid, amt FROM sim_hist`);
  await client.query(`UPDATE charges SET status = 'pagado' WHERE id IN (SELECT cid FROM sim_hist)`);
  await client.query(`INSERT INTO receipts (fk_school_id, fk_payment_id, number, issued_at)
    SELECT $1, pid, row_number() OVER (ORDER BY paid, pid), paid FROM sim_hist`, [S]);
  await client.query(`UPDATE school_payment_settings SET last_receipt_number = (SELECT COUNT(*) FROM sim_hist) WHERE fk_school_id = $1`, [S]);

  // Notas de los bimestres 1 a 3 (dos por curso) y del mes simulado en el bimestre 4 (tarea, práctica y examen)
  const notas = [];
  const cursosDe = Object.values(cursos);
  for (const e of estudiantes) {
    for (const c of cursosDe) {
      const sesgo = normal(0, 1.2);
      for (const b of bimestres.slice(0, 3)) {
        notas.push([e.id, c, b, nota(normal(e.habilidad + sesgo, 1.6)), '2', S, periodo]);
        notas.push([e.id, c, b, nota(normal(e.habilidad + sesgo, 1.8)), '1', S, periodo]);
      }
      notas.push([e.id, c, bimestres[3], nota(normal(e.habilidad + sesgo + 0.5, 1.5)), '2', S, periodo]);
      notas.push([e.id, c, bimestres[3], nota(normal(e.habilidad + sesgo, 1.7)), '3', S, periodo]);
      notas.push([e.id, c, bimestres[3], nota(normal(e.habilidad + sesgo - 0.3, 2)), '1', S, periodo]);
    }
  }
  await masivo(client, 'calificaciones', ['fk_student_id', 'fk_course_id', 'fk_periodo_evaluacion', 'nota', 'tipo_evaluacion', 'fk_school_id', 'fk_academic_periods'],
    ['int', 'int', 'int', 'numeric', 'text', 'int', 'int'], notas);

  // Asistencia de cada día hábil del mes
  const dias = diasHabiles();
  const asis = [];
  for (const d of dias) {
    for (const e of estudiantes) {
      const r = rnd();
      const falta = e.faltón ? 0.16 : 0.03;
      const status = r < falta ? 'falta' : r < falta + 0.05 ? 'tarde' : r < falta + 0.065 ? 'justificado' : 'presente';
      asis.push([e.id, d, status, S]);
    }
  }
  await masivo(client, 'asistencias', ['fk_student_id', 'date', 'status', 'fk_school_id'], ['int', 'date', 'text', 'int'], asis);

  // Pagos del mes simulado: pensión de noviembre (vence el 30/11) y algunos adelantos de diciembre
  const VOUCHER = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c40000000049454e44ae426082', 'hex');
  const diasPago = dias;
  let porValidar = 0;
  let rechazados = 0;
  let cobrados = 0;
  for (const e of estudiantes.filter((x) => x.pagaHasta === '2026-10-31')) {
    if (rnd() < 0.12) continue; // aún no paga noviembre
    const cuota = (await one(`SELECT final_amount FROM charges WHERE fk_student_id = $1 AND due_date = '2026-11-30'`, [e.id]));
    let monto = Number(cuota.final_amount);
    if (rnd() < 0.15) {
      const dic = await one(`SELECT final_amount FROM charges WHERE fk_student_id = $1 AND due_date = '2026-12-31'`, [e.id]);
      monto += Number(dic.final_amount); // adelanta diciembre
    }
    const fecha = uno(diasPago);
    const porVoucher = rnd() < 0.35;
    const method = porVoucher ? uno(['yape', 'yape', 'plin', 'transferencia']) : uno(['efectivo', 'efectivo', 'yape', 'transferencia']);
    const op = method === 'efectivo' ? null : `${method === 'transferencia' ? 'TR' : method.toUpperCase().slice(0, 2)}${entre(10000000, 99999999)}`;
    // Vouchers recientes quedan por validar; uno con el monto equivocado se rechaza
    let estado = 'aprobado';
    if (porVoucher && fecha >= '2026-12-11' && porValidar < 4) estado = 'por_validar';
    else if (porVoucher && rechazados < 2 && rnd() < 0.2) estado = 'rechazado';
    const p = (await one(
      `INSERT INTO payments (fk_school_id, fk_student_id, amount, method, operation_number, paid_at, voucher, voucher_mime, status, source, reject_reason,
                             registered_by, validated_by, validated_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING id`,
      [S, e.id, monto.toFixed(2), method, op, fecha, porVoucher ? VOUCHER : null, porVoucher ? 'image/png' : null, estado, porVoucher ? 'apoderado' : 'caja',
        estado === 'rechazado' ? 'El número de operación no aparece en nuestra cuenta. Vuelva a enviar la foto completa del voucher.' : null,
        porVoucher ? null : secretaria, estado === 'por_validar' ? null : secretaria, estado === 'por_validar' ? null : `${fecha} 16:00`, `${fecha} ${porVoucher ? '20:15' : '10:30'}`],
    )).id;
    if (estado === 'aprobado') {
      const asignado = await applyPayment(client, { schoolId: S, paymentId: p, studentId: e.id, amount: monto.toFixed(2) });
      await issueReceipt(client, { schoolId: S, paymentId: p });
      await client.query(`UPDATE receipts SET issued_at = $1 WHERE fk_payment_id = $2`, [`${fecha} 16:00`, p]);
      await audit(client, { schoolId: S, userId: secretaria, action: porVoucher ? 'pago_aprobado' : 'pago_registrado', paymentId: p, detail: { amount: monto.toFixed(2), method, allocations: asignado } });
      cobrados += 1;
    } else if (estado === 'rechazado') {
      await audit(client, { schoolId: S, userId: secretaria, action: 'pago_rechazado', paymentId: p, reason: 'Número de operación no encontrado' });
      rechazados += 1;
    } else {
      porValidar += 1;
    }
    await client.query(`UPDATE payment_audit_log SET created_at = $1 WHERE fk_payment_id = $2`, [`${fecha} 16:00`, p]);
  }
  // Dos morosos hacen un abono parcial en caja
  for (const e of estudiantes.filter((x) => x.pagaHasta !== '2026-10-31').slice(0, 2)) {
    const fecha = uno(diasPago);
    const p = (await one(
      `INSERT INTO payments (fk_school_id, fk_student_id, amount, method, paid_at, status, source, registered_by, validated_by, validated_at, created_at)
       VALUES ($1, $2, 200.00, 'efectivo', $3::date, 'aprobado', 'caja', $4, $4, $3::timestamptz, $3::timestamptz) RETURNING id`, [S, e.id, fecha, secretaria],
    )).id;
    await applyPayment(client, { schoolId: S, paymentId: p, studentId: e.id, amount: '200.00' });
    await issueReceipt(client, { schoolId: S, paymentId: p });
    await client.query(`UPDATE receipts SET issued_at = $1::timestamptz WHERE fk_payment_id = $2`, [fecha, p]);
    cobrados += 1;
  }
  await refreshLateFees(client, S);

  // Avisos del mes
  const avisos = [
    ['2026-11-23 08:00', 'Inicio de la última etapa del año', 'Estimadas familias: comenzamos la recta final del año escolar. Les pedimos reforzar la puntualidad y la revisión diaria de tareas.', false, 'todos', null],
    ['2026-11-27 12:00', 'Vencimiento de la pensión de noviembre', 'Les recordamos que la pensión de noviembre vence el lunes 30. Pueden pagar en caja, por Yape o transferencia e informar el voucher desde su portal.', true, 'apoderados', null],
    ['2026-12-02 09:30', 'Reunión de docentes', 'Reunión de coordinación el jueves 3 a las 3:30 p. m. en la sala de profesores. Traer el avance de notas del bimestre.', false, 'personal', null],
    ['2026-12-07 10:00', 'Feriado 8 de diciembre', 'El martes 8 de diciembre no hay clases por el feriado de la Inmaculada Concepción. Las clases continúan el miércoles 9.', true, 'todos', null],
    ['2026-12-14 15:00', 'Visita al museo – 1.er grado', 'El viernes 18 el 1.er grado visitará el museo de historia natural. Enviar la autorización firmada hasta el miércoles 16.', false, 'seccion', secciones[0].id],
    ['2026-12-21 08:00', 'Clausura del año escolar', 'La clausura será el martes 22 a las 10:00 a. m. en el patio principal. Se entregarán las libretas del cuarto bimestre.', true, 'todos', null],
  ];
  for (const [fecha, titulo, cuerpo, importante, audiencia, seccion] of avisos) {
    await client.query(
      `INSERT INTO announcements (fk_school_id, title, body, important, audience, fk_section_id, created_by, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [S, titulo, cuerpo, importante, audiencia, seccion, director, fecha],
    );
  }

  // Suscripción a la plataforma: plan demo (inactivo, no se ofrece a otros colegios), facturas de noviembre y diciembre pagadas
  let planDemo = (await one(`SELECT id FROM plans WHERE name = $1`, [PLAN_DEMO]))?.id;
  if (!planDemo) {
    planDemo = (await one(
      `INSERT INTO plans (name, pricing_type, price, student_limit, modules, active) VALUES ($1, 'por_alumno', 4.50, 300, '{pagos,libretas,siagie,horarios,comunicaciones}', false) RETURNING id`,
      [PLAN_DEMO],
    )).id;
  }
  await client.query(
    `INSERT INTO subscriptions (fk_school_id, fk_plan_id, status, billing_cycle, grace_days, trial_ends_at, starts_at, created_at)
     VALUES ($1, $2, 'activa', 'mensual', 7, '2026-03-17', '2026-03-17', '2026-02-15')`, [S, planDemo],
  );
  const superadmin = (await one(`SELECT id FROM users WHERE is_superadmin ORDER BY id LIMIT 1`))?.id ?? null;
  for (const [corte, pagado] of [['2026-11-01', '2026-11-08'], ['2026-12-01', '2026-12-09']]) {
    const { creadas } = await generarFacturas(client, { corte, schoolId: S, userId: superadmin });
    for (const f of creadas) {
      await client.query(
        `INSERT INTO platform_payments (fk_school_id, fk_invoice_id, amount, method, operation_number, paid_at, status, source, registered_by, validated_by, validated_at, created_at)
         VALUES ($1, $2, $3, 'transferencia', $4, $5::date, 'aprobado', 'plataforma', $6, $6, $5::timestamptz, $5::timestamptz)`,
        [S, f.id, f.amount, `SIM${S}${corte.replace(/-/g, '')}`, pagado, superadmin],
      );
      await recalcularFactura(client, f.id, { userId: superadmin });
    }
  }

  return {
    S, clave, cuentas, dias: dias.length, estudiantes: estudiantes.length, familias: familias.length,
    notas: notas.length, asistencias: asis.length, cobrados, porValidar, rechazados,
    morosos: estudiantes.filter((e) => e.pagaHasta !== '2026-10-31').length,
  };
}

// ─── Principal ───────────────────────────────────────────────────────────────
const client = await db.connect();
try {
  await client.query('BEGIN');
  const existe = (await client.query(`SELECT 1 FROM school WHERE slug = $1`, [SLUG])).rowCount > 0;
  if (args.has('--borrar')) {
    const ok = await borrar(client);
    await client.query('COMMIT');
    console.log(ok ? `Se borró «${NOMBRE}» y todos sus datos.` : 'No hay colegio de simulación que borrar.');
  } else {
    if (existe && !args.has('--reiniciar')) {
      await client.query('ROLLBACK');
      console.log(`«${NOMBRE}» ya existe. Usa --reiniciar para volver a crearlo o --borrar para quitarlo.`);
    } else {
      if (existe) await borrar(client);
      const r = await simular(client);
      await client.query('COMMIT');
      console.log(`\n«${NOMBRE}» creado con un mes de actividad (${DESDE} al ${HASTA}, ${r.dias} días de clase).`);
      console.log(`  ${r.estudiantes} estudiantes activos en 3 secciones, ${r.familias} familias, 6 docentes`);
      console.log(`  ${r.asistencias} registros de asistencia y ${r.notas} notas (4 bimestres)`);
      console.log(`  ${r.cobrados} pagos en el mes, ${r.porValidar} vouchers por validar, ${r.rechazados} rechazados, ${r.morosos} alumnos morosos`);
      console.log('  6 avisos, suscripción activa con facturas de noviembre y diciembre pagadas\n');
      console.log('Cuentas de acceso (todas con la misma contraseña de demostración):');
      for (const c of r.cuentas) console.log(`  ${c.correo.padEnd(32)} ${c.etiqueta}`);
      console.log(`\n  Contraseña: ${r.clave}`);
      console.log('  Guárdala ahora: no se vuelve a mostrar. Si la pierdes, ejecuta con --reiniciar.\n');
    }
  }
} catch (err) {
  await client.query('ROLLBACK').catch(() => {});
  console.error('No se pudo completar la simulación; no se guardó nada:', err.message);
  process.exitCode = 1;
} finally {
  client.release();
  await db.end();
}
