import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';

export const ACCESS_TOKEN_TTL = '15m';
export const REFRESH_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 días
export const REFRESH_COOKIE_NAME = 'rt';

const JWT_OPTIONS = { issuer: 'sistema-educativo', audience: 'sistema-educativo-api' };

// Access token de corta duración con el usuario y su colegio
// tv = versión de credenciales del usuario (cambia al cambiar la contraseña)
export const signAccessToken = ({ userId, schoolId, isSuperadmin, tokenVersion }) =>
  jwt.sign(
    { school_id: schoolId ?? null, is_superadmin: Boolean(isSuperadmin), tv: tokenVersion ?? 0 },
    env.JWT_ACCESS_SECRET,
    { ...JWT_OPTIONS, subject: String(userId), expiresIn: ACCESS_TOKEN_TTL, algorithm: 'HS256' },
  );

// Lanza un error si el token es inválido, expiró o fue firmado con otro secreto/algoritmo
export const verifyAccessToken = (token) =>
  jwt.verify(token, env.JWT_ACCESS_SECRET, { ...JWT_OPTIONS, algorithms: ['HS256'] });

// Token opaco aleatorio (refresh, invitación, recuperación). Solo se guarda su hash.
export const generateOpaqueToken = () => crypto.randomBytes(32).toString('base64url');

// SHA-256 basta para tokens aleatorios de 256 bits (no son contraseñas)
export const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

export const refreshCookieOptions = () => ({
  httpOnly: true,
  secure: env.NODE_ENV !== 'test',
  sameSite: 'strict',
  path: '/api/auth',
  maxAge: REFRESH_TOKEN_TTL_MS,
});
