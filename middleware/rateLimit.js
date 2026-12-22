import { rateLimit } from 'express-rate-limit';

const handler = (req, res) =>
  res.status(429).json({ error: 'Demasiadas solicitudes. Intenta de nuevo más tarde.' });

const make = (windowMs, limit) =>
  rateLimit({ windowMs, limit, standardHeaders: 'draft-8', legacyHeaders: false, handler });

// Por IP. El bloqueo por cuenta (5 intentos) se aplica aparte en el login.
export const loginLimiter = make(15 * 60 * 1000, 10);          // 10 intentos / 15 min
export const refreshLimiter = make(15 * 60 * 1000, 60);        // 60 renovaciones / 15 min
export const accountUpdateLimiter = make(15 * 60 * 1000, 10);  // 10 cambios de datos propios / 15 min
export const invitationLimiter = make(15 * 60 * 1000, 20);    // 20 consultas de invitación / 15 min
export const forgotPasswordLimiter = make(60 * 60 * 1000, 5);  // 5 solicitudes / hora
