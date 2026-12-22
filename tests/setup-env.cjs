// Carga .env.test ANTES que cualquier módulo de la app y aborta si apunta a la base principal.
const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('dotenv');

const root = path.join(__dirname, '..');
const testFile = path.join(root, '.env.test');
if (!fs.existsSync(testFile)) {
  throw new Error('Falta .env.test con la base de datos de tests (rama de Neon).');
}

const testEnv = dotenv.parse(fs.readFileSync(testFile));
const mainEnv = fs.existsSync(path.join(root, '.env')) ? dotenv.parse(fs.readFileSync(path.join(root, '.env'))) : {};
const host = (url) => { try { return new URL(url).host; } catch { return null; } };

if (!testEnv.DATABASE_URL || host(testEnv.DATABASE_URL) === host(mainEnv.DATABASE_URL)) {
  throw new Error('⛔ .env.test apunta a la MISMA base que .env. Los tests borran datos: usa una rama de Neon aparte.');
}

Object.assign(process.env, testEnv, { NODE_ENV: 'test', DOTENV_CONFIG_QUIET: 'true' });
