// Genera las facturas del mes de la plataforma (lo que cada colegio le paga al dueño del SaaS).
// Uso: npm run facturar                      → fecha de corte = hoy
//      npm run facturar -- --fecha=2027-01-01
// Programarlo el día 1 de cada mes (cron o Programador de tareas de Windows). No duplica facturas.
import 'dotenv/config';
import { db } from '../config/db.js';
import { generarFacturas, codigoFactura } from '../utils/suscripciones.js';

const arg = process.argv.find((a) => a.startsWith('--fecha='));
const fecha = arg ? arg.slice('--fecha='.length) : null;
if (fecha && !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
  console.error('La fecha debe tener el formato AAAA-MM-DD');
  process.exit(1);
}

const client = await db.connect();
try {
  await client.query('BEGIN');
  const out = await generarFacturas(client, { corte: fecha });
  await client.query('COMMIT');
  console.log(`Fecha de corte: ${out.fecha}. Suscripciones revisadas: ${out.revisadas}. Facturas nuevas: ${out.creadas.length}.`);
  for (const f of out.creadas) console.log(`  ${codigoFactura(f.number)} · colegio ${f.fk_school_id} · ${f.billable_students} alumnos · S/ ${f.amount}`);
} catch (err) {
  await client.query('ROLLBACK');
  console.error('No se pudieron generar las facturas:', err.message);
  process.exitCode = 1;
} finally {
  client.release();
  await db.end();
}
