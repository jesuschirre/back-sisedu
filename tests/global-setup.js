// Antes de todos los tests: aplica migraciones y vacía la base de tests.
// El catálogo de permisos lo crea una migración y es parte del esquema: no se vacía.
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);

export default async function globalSetup() {
  require('./setup-env.cjs');

  execSync('npx node-pg-migrate up -m migrations --envPath .env.test', { stdio: 'pipe', env: process.env });

  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  const { rows } = await client.query(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename NOT IN ('pgmigrations', 'permission')`,
  );
  await client.query(`TRUNCATE ${rows.map((r) => `"${r.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`);
  await client.end();
}
