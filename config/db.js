import pg from 'pg';
import { env } from './env.js';

const { Pool } = pg;

export const db = new Pool({
  connectionString: env.DATABASE_URL,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
});

// Neon cierra las conexiones inactivas; sin este listener el proceso se cae
db.on('error', (err) => {
  console.error('Error inesperado en el pool de PostgreSQL:', err.message);
});
