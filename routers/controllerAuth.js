import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { db } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { getUserPermissions } from '../middleware/permissions.js';
import { accountUpdateLimiter, forgotPasswordLimiter, invitationLimiter, loginLimiter, refreshLimiter } from '../middleware/rateLimit.js';
import { env } from '../config/env.js';
import { createPasswordReset, revokePendingLinks } from '../utils/invitations.js';
import { newPasswordSchema } from '../utils/passwordPolicy.js';
import { logAuthEvent } from '../utils/audit.js';
import { hashPassword, needsRehash, verifyPassword } from '../utils/password.js';
import { suscripcionParaSesion } from '../utils/suscripciones.js';
import {
  REFRESH_COOKIE_NAME,
  REFRESH_TOKEN_TTL_MS,
  generateOpaqueToken,
  hashToken,
  refreshCookieOptions,
  signAccessToken,
} from '../utils/tokens.js';

const router = Router();

const MAX_FAILED_ATTEMPTS = 5;
const LOCK_MINUTES = 15;
// Si un refresh token rotado se reusa dentro de este margen, se asume una carrera
// entre pestañas y no un robo, así que no se cierran todas las sesiones.
const REUSE_GRACE_MS = 10 * 1000;

// Mismo mensaje para cualquier fallo: no revela si el correo existe ni por qué falló
const GENERIC_LOGIN_ERROR = 'Credenciales inválidas. Si fallaste varios intentos, espera 15 minutos.';

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().max(254).email(),
  password: z.string().min(1).max(128),
});

const USER_SELECT = `
  SELECT u.id, u.username, u.email, u.state, u.password_hash, u.fk_people_id,
         u.is_superadmin, u.token_version,
         (u.locked_until IS NOT NULL AND u.locked_until > NOW()) AS is_locked,
         p.name, p.dni, p.email AS person_email, p.address, p.fk_school_id,
         s.status AS school_status,
         (SELECT t.id FROM teacher t WHERE t.fk_people_id = u.fk_people_id LIMIT 1) AS teacher_id,
         (SELECT pa.id FROM parent pa WHERE pa.fk_people_id = u.fk_people_id LIMIT 1) AS parent_id
    FROM users u
    LEFT JOIN people p ON p.id = u.fk_people_id
    LEFT JOIN school s ON s.id = p.fk_school_id
`;

// Un usuario puede tener sesión si está activo y su colegio también (el superadmin no tiene colegio)
const isAllowedToSignIn = (user) =>
  user.state === 'activo' &&
  (user.is_superadmin || (user.fk_school_id != null && user.school_status === 'activo'));

// Sesión + suscripción del colegio (módulos del plan y aviso de pago) para el frontend
const sessionBody = async (user, accessToken, permissions) => ({
  ...toResponse(user, accessToken, permissions),
  subscription: user.is_superadmin ? null : await suscripcionParaSesion(user.fk_school_id),
});

// Lo que se envía al frontend: nunca hashes ni datos de bloqueo
const toResponse = (user, accessToken, permissions) => ({
  accessToken,
  permissions,
  user: {
    id: user.id,
    username: user.username,
    email: user.email,
    state: user.state,
    fk_people_id: user.fk_people_id,
    is_superadmin: user.is_superadmin,
  },
  person: user.fk_people_id
    ? {
        id: user.fk_people_id,
        name: user.name,
        dni: user.dni,
        email: user.person_email,
        address: user.address,
        fk_school_id: user.fk_school_id,
        // Ficha de docente (si la tiene): decide el inicio que ve
        teacher_id: user.teacher_id ?? null,
        parent_id: user.parent_id ?? null,
      }
    : null,
});

// Lista de códigos de permiso del usuario, para que el frontend muestre u oculte opciones.
// Es solo informativa: el backend vuelve a comprobar cada permiso en cada petición.
const permissionsFor = async (user, client = db) => {
  if (user.is_superadmin) {
    const { rows } = await client.query('SELECT codigo FROM permission ORDER BY codigo');
    return rows.map((r) => r.codigo);
  }
  return getUserPermissions(user.id, user.fk_school_id, client);
};

const accessTokenFor = (user) =>
  signAccessToken({
    userId: user.id, schoolId: user.fk_school_id, isSuperadmin: user.is_superadmin, tokenVersion: user.token_version,
  });

// Crea un refresh token (solo se guarda su hash) y lo pone en la cookie httpOnly
const issueRefreshToken = async (client, res, req, userId, familyId = crypto.randomUUID()) => {
  const raw = generateOpaqueToken();
  const { rows } = await client.query(
    `INSERT INTO refresh_tokens (fk_user_id, token_hash, family_id, expires_at, created_ip, user_agent)
     VALUES ($1, $2, $3, NOW() + ($4 || ' milliseconds')::interval, $5, $6)
     RETURNING id`,
    [userId, hashToken(raw), familyId, String(REFRESH_TOKEN_TTL_MS), req.ip?.slice(0, 45) ?? null,
      req.get('user-agent')?.slice(0, 255) ?? null],
  );
  res.cookie(REFRESH_COOKIE_NAME, raw, refreshCookieOptions());
  return rows[0].id;
};

const clearRefreshCookie = (res) => {
  const { maxAge, ...options } = refreshCookieOptions();
  res.clearCookie(REFRESH_COOKIE_NAME, options);
};

// POST /api/auth/login
router.post('/login', loginLimiter, async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Ingresa un correo válido y tu contraseña' });
  }
  const { email, password } = parsed.data;

  try {
    const { rows } = await db.query(`${USER_SELECT} WHERE LOWER(u.email) = $1`, [email]);
    const user = rows[0] ?? null;

    // Siempre se compara una contraseña (aunque el usuario no exista) para igualar tiempos
    const passwordOk = await verifyPassword(password, user?.password_hash ?? null);

    let reason = null;
    if (!user) reason = 'unknown_user';
    else if (user.is_locked) reason = 'locked';
    else if (!passwordOk) reason = 'bad_password';
    else if (!isAllowedToSignIn(user)) reason = 'inactive';

    if (reason) {
      if (reason === 'bad_password') {
        // Incremento atómico; al llegar a 5 se bloquea la cuenta y se reinicia el contador
        const { rows: upd } = await db.query(
          `UPDATE users
              SET locked_until = CASE WHEN failed_login_attempts + 1 >= $2
                                      THEN NOW() + ($3 || ' minutes')::interval ELSE locked_until END,
                  failed_login_attempts = CASE WHEN failed_login_attempts + 1 >= $2
                                               THEN 0 ELSE failed_login_attempts + 1 END
            WHERE id = $1
        RETURNING (locked_until IS NOT NULL AND locked_until > NOW()) AS is_locked`,
          [user.id, MAX_FAILED_ATTEMPTS, String(LOCK_MINUTES)],
        );
        if (upd[0]?.is_locked) {
          await logAuthEvent({ event: 'account_locked', success: false, userId: user.id, schoolId: user.fk_school_id, req });
        }
      }
      await logAuthEvent({
        event: 'login_failed', success: false, userId: user?.id ?? null, schoolId: user?.fk_school_id ?? null,
        req, metadata: { reason },
      });
      return res.status(401).json({ error: GENERIC_LOGIN_ERROR });
    }

    const client = await db.connect();
    try {
      await client.query('BEGIN');

      // Migración transparente: los hashes antiguos (cost 10) se rehacen con cost 12
      const newHash = needsRehash(user.password_hash) ? await hashPassword(password) : null;
      await client.query(
        `UPDATE users
            SET failed_login_attempts = 0, locked_until = NULL, last_access = NOW(),
                password_hash = COALESCE($2, password_hash)
          WHERE id = $1`,
        [user.id, newHash],
      );

      await issueRefreshToken(client, res, req, user.id);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    await logAuthEvent({ event: 'login_success', success: true, userId: user.id, schoolId: user.fk_school_id, req });
    return res.status(200).json(await sessionBody(user, accessTokenFor(user), await permissionsFor(user)));
  } catch (error) {
    console.error('❌ Error en el login:', error);
    return res.status(500).json({ error: 'Error interno del servidor' });
  }
});

// POST /api/auth/refresh: rota el refresh token y entrega un access token nuevo
router.post('/refresh', refreshLimiter, async (req, res) => {
  const raw = req.cookies?.[REFRESH_COOKIE_NAME];
  if (!raw) {
    return res.status(401).json({ error: 'Sesión no encontrada' });
  }

  const client = await db.connect();
  try {
    await client.query('BEGIN');

    const { rows } = await client.query(
      `SELECT id, fk_user_id, family_id, revoked_at, replaced_by_id,
              expires_at <= NOW() AS is_expired,
              revoked_at > NOW() - ($2 || ' milliseconds')::interval AS revoked_recently
         FROM refresh_tokens WHERE token_hash = $1 FOR UPDATE`,
      [hashToken(raw), String(REUSE_GRACE_MS)],
    );
    const stored = rows[0];

    if (!stored) {
      await client.query('COMMIT');
      clearRefreshCookie(res);
      return res.status(401).json({ error: 'Sesión inválida' });
    }

    if (stored.revoked_at) {
      // Solo es sospechoso reusar un token que fue ROTADO (tiene reemplazo).
      // Uno revocado por logout o cambio de contraseña simplemente se rechaza.
      const wasRotated = stored.replaced_by_id != null;
      const benignRace = wasRotated && stored.revoked_recently;

      if (wasRotated && !benignRace) {
        // Reuso de un token ya rotado: posible robo. Se cierra toda esa sesión.
        await client.query(
          `UPDATE refresh_tokens SET revoked_at = NOW() WHERE family_id = $1 AND revoked_at IS NULL`,
          [stored.family_id],
        );
        await logAuthEvent({ event: 'refresh_token_reuse', success: false, userId: stored.fk_user_id, req }, client);
      }
      await client.query('COMMIT');
      if (!benignRace) clearRefreshCookie(res);
      return res.status(401).json({ error: 'Sesión inválida' });
    }

    if (stored.is_expired) {
      await client.query('COMMIT');
      clearRefreshCookie(res);
      return res.status(401).json({ error: 'Sesión expirada' });
    }

    const { rows: users } = await client.query(`${USER_SELECT} WHERE u.id = $1`, [stored.fk_user_id]);
    const user = users[0];

    if (!user || !isAllowedToSignIn(user)) {
      await client.query(
        `UPDATE refresh_tokens SET revoked_at = NOW() WHERE family_id = $1 AND revoked_at IS NULL`,
        [stored.family_id],
      );
      await client.query('COMMIT');
      clearRefreshCookie(res);
      return res.status(401).json({ error: 'Sesión inválida' });
    }

    // Rotación: el token usado se revoca y se enlaza con el nuevo
    const newId = await issueRefreshToken(client, res, req, user.id, stored.family_id);
    await client.query(
      `UPDATE refresh_tokens SET revoked_at = NOW(), replaced_by_id = $2 WHERE id = $1`,
      [stored.id, newId],
    );
    await client.query('COMMIT');

    return res.status(200).json(await sessionBody(user, accessTokenFor(user), await permissionsFor(user, client)));
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('❌ Error al renovar la sesión:', error);
    return res.status(500).json({ error: 'Error interno del servidor' });
  } finally {
    client.release();
  }
});

// POST /api/auth/logout: revoca la sesión actual (toda su familia de tokens)
router.post('/logout', async (req, res) => {
  const raw = req.cookies?.[REFRESH_COOKIE_NAME];
  clearRefreshCookie(res);

  if (!raw) {
    return res.status(200).json({ message: 'Sesión cerrada' });
  }

  try {
    const { rows } = await db.query(
      `UPDATE refresh_tokens SET revoked_at = NOW()
        WHERE family_id = (SELECT family_id FROM refresh_tokens WHERE token_hash = $1)
          AND revoked_at IS NULL
    RETURNING fk_user_id`,
      [hashToken(raw)],
    );
    if (rows[0]) {
      await logAuthEvent({ event: 'logout', success: true, userId: rows[0].fk_user_id, req });
    }
  } catch (error) {
    console.error('❌ Error al cerrar sesión:', error);
  }
  return res.status(200).json({ message: 'Sesión cerrada' });
});

// GET /api/auth/me: datos del usuario autenticado
router.get('/me', requireAuth, async (req, res) => {
  try {
    const { rows } = await db.query(`${USER_SELECT} WHERE u.id = $1`, [req.auth.userId]);
    const user = rows[0];
    if (!user || !isAllowedToSignIn(user)) {
      return res.status(401).json({ error: 'No autenticado' });
    }
    const { accessToken, ...data } = await sessionBody(user, null, await permissionsFor(user));
    return res.status(200).json(data);
  } catch (error) {
    console.error('❌ Error al obtener el usuario actual:', error);
    return res.status(500).json({ error: 'Error interno del servidor' });
  }
});

// PUT /api/auth/me: el usuario edita sus propios datos (pantalla Configuración).
// No permite cambiar rol, estado ni colegio. Cambiar correo o contraseña exige la contraseña actual.
const updateMeSchema = z.object({
  name: z.string().trim().min(1).max(150),
  dni: z.string().trim().regex(/^\d{8}$/, 'El DNI debe tener 8 números'),
  email: z.string().trim().toLowerCase().max(254).email(),
  address: z.string().trim().max(255).optional().nullable(),
  username: z.string().trim().min(3).max(150),
  currentPassword: z.string().max(128).optional(),
  newPassword: newPasswordSchema.optional(),
}).strict();

router.put('/me', requireAuth, accountUpdateLimiter, async (req, res) => {
  const parsed = updateMeSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const { name, dni, email, username, currentPassword, newPassword } = parsed.data;
  const address = parsed.data.address || null;

  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(`${USER_SELECT} WHERE u.id = $1 FOR UPDATE OF u`, [req.auth.userId]);
    const user = rows[0];
    if (!user || !isAllowedToSignIn(user)) {
      await client.query('ROLLBACK');
      return res.status(401).json({ error: 'No autenticado' });
    }

    const changesEmail = email !== (user.email ?? '').toLowerCase();
    if (changesEmail || newPassword) {
      const ok = Boolean(currentPassword) && (await verifyPassword(currentPassword, user.password_hash));
      if (!ok) {
        await client.query('ROLLBACK');
        await logAuthEvent({
          event: 'account_update', success: false, userId: user.id, schoolId: user.fk_school_id, req,
          metadata: { reason: 'bad_current_password' },
        });
        return res.status(400).json({ error: 'La contraseña actual no es correcta' });
      }
    }

    if (user.fk_people_id) {
      await client.query(
        `UPDATE people SET name = $1, dni = $2, email = $3, address = $4 WHERE id = $5`,
        [name, dni, email, address, user.fk_people_id],
      );
    }
    await client.query(`UPDATE users SET username = $1, email = $2 WHERE id = $3`, [username, email, user.id]);

    if (newPassword) {
      // Cambio de contraseña: se cierran todas las sesiones y se abre una nueva solo para este dispositivo
      await client.query(
        `UPDATE users SET password_hash = $1, password_changed_at = NOW(), token_version = token_version + 1
          WHERE id = $2`,
        [await hashPassword(newPassword), user.id],
      );
      await client.query(
        `UPDATE refresh_tokens SET revoked_at = NOW() WHERE fk_user_id = $1 AND revoked_at IS NULL`,
        [user.id],
      );
      await issueRefreshToken(client, res, req, user.id);
    }

    const { rows: updated } = await client.query(`${USER_SELECT} WHERE u.id = $1`, [user.id]);
    await client.query('COMMIT');

    await logAuthEvent({
      event: newPassword ? 'password_change' : 'account_update', success: true,
      userId: user.id, schoolId: user.fk_school_id, req,
      metadata: { email_changed: changesEmail },
    });

    const fresh = updated[0];
    return res.status(200).json(await sessionBody(fresh, accessTokenFor(fresh), await permissionsFor(fresh)));
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.code === '23505') {
      return res.status(409).json({ error: 'El DNI, el correo o el nombre de usuario ya están registrados' });
    }
    console.error('❌ Error al actualizar los datos propios:', error);
    return res.status(500).json({ error: 'Error interno del servidor' });
  } finally {
    client.release();
  }
});

// ---------------------------------------------------------------------------
// Invitaciones: el invitado abre el enlace y define su contraseña.
// El mismo mensaje para token inexistente, usado o vencido: no revela cuál fue.
const INVALID_INVITATION = 'El enlace de invitación no es válido o ya expiró. Pide uno nuevo al administrador.';
const tokenSchema = z.string().min(20).max(100).regex(/^[A-Za-z0-9_-]+$/);

const findInvitation = (client, rawToken, lock = false) =>
  client.query(
    `SELECT t.id, t.fk_user_id, u.email, u.state, p.name, s.name AS school_name
       FROM auth_tokens t
       JOIN users u ON u.id = t.fk_user_id
       LEFT JOIN people p ON p.id = u.fk_people_id
       LEFT JOIN school s ON s.id = p.fk_school_id
      WHERE t.token_hash = $1 AND t.type = 'invitation'
        AND t.used_at IS NULL AND t.revoked_at IS NULL AND t.expires_at > NOW()
        AND u.password_hash IS NULL AND u.state = 'activo'
        AND (s.id IS NULL OR s.status = 'activo')
      ${lock ? 'FOR UPDATE OF t, u' : ''}`,
    [hashToken(rawToken)],
  );

// POST /api/auth/invitation/check { token }: datos para mostrar en el formulario
router.post('/invitation/check', invitationLimiter, async (req, res) => {
  const parsed = tokenSchema.safeParse(req.body?.token);
  if (!parsed.success) return res.status(400).json({ error: INVALID_INVITATION });
  try {
    const { rows } = await findInvitation(db, parsed.data);
    if (rows.length === 0) return res.status(400).json({ error: INVALID_INVITATION });
    const { name, email, school_name: school } = rows[0];
    return res.status(200).json({ name, email, school });
  } catch (error) {
    console.error('❌ Error al validar la invitación:', error);
    return res.status(500).json({ error: 'Error interno del servidor' });
  }
});

const acceptSchema = z.object({
  token: tokenSchema,
  password: newPasswordSchema,
}).strict();

// POST /api/auth/invitation/accept { token, password }: define la contraseña y activa la cuenta
router.post('/invitation/accept', invitationLimiter, async (req, res) => {
  const parsed = acceptSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    const isPassword = parsed.error.issues.some((i) => i.path[0] === 'password');
    return res.status(400).json({ error: isPassword ? parsed.error.issues.find((i) => i.path[0] === 'password').message : INVALID_INVITATION });
  }
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await findInvitation(client, parsed.data.token, true);
    if (rows.length === 0) {
      await client.query('ROLLBACK');
      await logAuthEvent({ event: 'invitation_accepted', success: false, req, metadata: { reason: 'invalid_token' } });
      return res.status(400).json({ error: INVALID_INVITATION });
    }
    const { id: tokenId, fk_user_id: userId } = rows[0];

    // Abrir el enlace del correo también verifica ese correo
    await client.query(
      `UPDATE users SET password_hash = $1, password_changed_at = NOW(), email_verified_at = NOW(),
              token_version = token_version + 1, failed_login_attempts = 0, locked_until = NULL
        WHERE id = $2`,
      [await hashPassword(parsed.data.password), userId],
    );
    // Un solo uso: este token queda usado y cualquier otra invitación pendiente, revocada
    await client.query(`UPDATE auth_tokens SET used_at = NOW() WHERE id = $1`, [tokenId]);
    await revokePendingLinks(client, userId, 'invitation');
    await client.query('COMMIT');

    const { rows: u } = await db.query(`SELECT p.fk_school_id FROM users u LEFT JOIN people p ON p.id = u.fk_people_id WHERE u.id = $1`, [userId]);
    await logAuthEvent({ event: 'invitation_accepted', success: true, userId, schoolId: u[0]?.fk_school_id ?? null, req,
      metadata: { token_id: String(tokenId) } });
    return res.status(200).json({ message: 'Contraseña creada. Ya puedes iniciar sesión.' });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('❌ Error al aceptar la invitación:', error);
    return res.status(500).json({ error: 'Error interno del servidor' });
  } finally {
    client.release();
  }
});

// ---------------------------------------------------------------------------
// Recuperación de contraseña

const FORGOT_MESSAGE = 'Si el correo está registrado, se generó un enlace para restablecer la contraseña. Vence en 1 hora.';
const INVALID_RESET = 'El enlace para restablecer la contraseña no es válido o ya expiró. Pide uno nuevo.';

// POST /api/auth/forgot-password { email }
// Siempre responde lo mismo, exista o no el correo. Como aún no se envían correos,
// en desarrollo el enlace se escribe en la consola del servidor; en producción no se
// muestra en ningún sitio (el administrador puede generar uno desde la tabla de usuarios).
router.post('/forgot-password', forgotPasswordLimiter, async (req, res) => {
  const parsed = z.object({ email: z.string().trim().toLowerCase().max(254).email() }).safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: 'Escribe un correo válido' });
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT u.id, p.fk_school_id
         FROM users u
         LEFT JOIN people p ON p.id = u.fk_people_id
         LEFT JOIN school s ON s.id = p.fk_school_id
        WHERE lower(u.email) = $1 AND u.state = 'activo' AND u.password_hash IS NOT NULL
          AND (u.is_superadmin OR s.status = 'activo')
        FOR UPDATE OF u`,
      [parsed.data.email],
    );
    if (rows.length === 0) {
      await client.query('ROLLBACK');
      await logAuthEvent({ event: 'password_reset_requested', success: false, req, metadata: { reason: 'unknown_email' } });
      return res.status(200).json({ message: FORGOT_MESSAGE });
    }
    const reset = await createPasswordReset(client, rows[0].id);
    await client.query('COMMIT');
    await logAuthEvent({ event: 'password_reset_requested', success: true, userId: rows[0].id, schoolId: rows[0].fk_school_id, req });
    if (env.NODE_ENV === 'development') {
      console.log(`🔑 [solo desarrollo] Enlace para restablecer la contraseña del usuario ${rows[0].id}: ${reset.url}`);
    }
    return res.status(200).json({ message: FORGOT_MESSAGE });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('❌ Error al solicitar el restablecimiento:', error);
    return res.status(500).json({ error: 'Error interno del servidor' });
  } finally {
    client.release();
  }
});

const findPasswordReset = (client, rawToken, lock = false) =>
  client.query(
    `SELECT t.id, t.fk_user_id, u.email, p.name, p.fk_school_id
       FROM auth_tokens t
       JOIN users u ON u.id = t.fk_user_id
       LEFT JOIN people p ON p.id = u.fk_people_id
       LEFT JOIN school s ON s.id = p.fk_school_id
      WHERE t.token_hash = $1 AND t.type = 'password_reset'
        AND t.used_at IS NULL AND t.revoked_at IS NULL AND t.expires_at > NOW()
        AND u.password_hash IS NOT NULL AND u.state = 'activo'
        AND (u.is_superadmin OR s.status = 'activo')
      ${lock ? 'FOR UPDATE OF t, u' : ''}`,
    [hashToken(rawToken)],
  );

// POST /api/auth/password-reset/check { token }: datos para mostrar en el formulario
router.post('/password-reset/check', invitationLimiter, async (req, res) => {
  const parsed = tokenSchema.safeParse(req.body?.token);
  if (!parsed.success) return res.status(400).json({ error: INVALID_RESET });
  try {
    const { rows } = await findPasswordReset(db, parsed.data);
    if (rows.length === 0) return res.status(400).json({ error: INVALID_RESET });
    return res.status(200).json({ name: rows[0].name, email: rows[0].email });
  } catch (error) {
    console.error('❌ Error al validar el enlace de restablecimiento:', error);
    return res.status(500).json({ error: 'Error interno del servidor' });
  }
});

// POST /api/auth/password-reset { token, password }: define la contraseña nueva
// y cierra todas las sesiones abiertas de ese usuario.
router.post('/password-reset', invitationLimiter, async (req, res) => {
  const parsed = acceptSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues.find((i) => i.path[0] === 'password');
    return res.status(400).json({ error: issue ? issue.message : INVALID_RESET });
  }
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await findPasswordReset(client, parsed.data.token, true);
    if (rows.length === 0) {
      await client.query('ROLLBACK');
      await logAuthEvent({ event: 'password_change', success: false, req, metadata: { via: 'reset_link', reason: 'invalid_token' } });
      return res.status(400).json({ error: INVALID_RESET });
    }
    const { id: tokenId, fk_user_id: userId, fk_school_id: schoolId } = rows[0];
    await client.query(
      `UPDATE users SET password_hash = $1, password_changed_at = NOW(),
              token_version = token_version + 1, failed_login_attempts = 0, locked_until = NULL
        WHERE id = $2`,
      [await hashPassword(parsed.data.password), userId],
    );
    await client.query(`UPDATE auth_tokens SET used_at = NOW() WHERE id = $1`, [tokenId]);
    await revokePendingLinks(client, userId, 'password_reset');
    await client.query(`UPDATE refresh_tokens SET revoked_at = NOW() WHERE fk_user_id = $1 AND revoked_at IS NULL`, [userId]);
    await client.query('COMMIT');
    await logAuthEvent({ event: 'password_change', success: true, userId, schoolId: schoolId ?? null, req,
      metadata: { via: 'reset_link', token_id: String(tokenId) } });
    return res.status(200).json({ message: 'Contraseña actualizada. Ya puedes iniciar sesión.' });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('❌ Error al restablecer la contraseña:', error);
    return res.status(500).json({ error: 'Error interno del servidor' });
  } finally {
    client.release();
  }
});

export default router;
