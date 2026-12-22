import 'dotenv/config';
import { z } from 'zod';

// Valida las variables de entorno al arrancar: si falta alguna obligatoria,
// el servidor no inicia (mejor fallar al arrancar que correr inseguro).
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().url(),
  JWT_ACCESS_SECRET: z.string().min(32, 'debe tener al menos 32 caracteres'),
  JWT_REFRESH_SECRET: z.string().min(32, 'debe tener al menos 32 caracteres'),
  // Número de proxies delante del servidor (Netlify en producción = 1, local = 0)
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  // Orígenes permitidos por CORS, separados por coma
  CORS_ORIGINS: z
    .string()
    .min(1)
    .transform((s) => s.split(',').map((o) => o.trim()).filter(Boolean)),
  // Dirección pública del frontend, para armar los enlaces de invitación.
  // Si no se define, se usa el primer origen de CORS_ORIGINS.
  APP_URL: z.string().url().optional(),
});

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  const detalles = parsed.error.issues
    .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
    .join('\n');
  console.error(`❌ Configuración inválida en .env:\n${detalles}`);
  process.exit(1);
}

if (parsed.data.JWT_ACCESS_SECRET === parsed.data.JWT_REFRESH_SECRET) {
  console.error('❌ JWT_ACCESS_SECRET y JWT_REFRESH_SECRET deben ser distintos');
  process.exit(1);
}

export const env = Object.freeze({
  ...parsed.data,
  APP_URL: (parsed.data.APP_URL ?? parsed.data.CORS_ORIGINS[0]).replace(/\/+$/, ''),
});
