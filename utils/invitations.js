import { env } from '../config/env.js';
import { getChannel } from '../channels/index.js';
import { generateOpaqueToken, hashToken } from './tokens.js';

export const INVITATION_TTL_HOURS = 48;
export const PASSWORD_RESET_TTL_HOURS = 1;

const LINKS = {
  invitation: { hours: INVITATION_TTL_HOURS, path: '/invitacion' },
  password_reset: { hours: PASSWORD_RESET_TTL_HOURS, path: '/restablecer' },
};

// Anula (revoca) los enlaces pendientes de un tipo para un usuario. Devuelve cuántos anuló.
export const revokePendingLinks = async (client, userId, type) => {
  const { rowCount } = await client.query(
    `UPDATE auth_tokens SET revoked_at = NOW()
      WHERE fk_user_id = $1 AND type = $2 AND used_at IS NULL AND revoked_at IS NULL`,
    [userId, type],
  );
  return rowCount;
};

// Crea un enlace de un solo uso del tipo indicado. Solo se guarda el hash del token.
// Los enlaces anteriores sin usar del mismo tipo para ese usuario quedan revocados.
// El token va en el fragmento (#) de la URL: el navegador no lo envía a ningún servidor
// ni aparece en logs ni en el encabezado Referer.
const createLink = async (client, type, userId, createdBy, channel = null) => {
  const { hours, path } = LINKS[type];
  await revokePendingLinks(client, userId, type);
  const raw = generateOpaqueToken();
  const { rows } = await client.query(
    `INSERT INTO auth_tokens (fk_user_id, type, token_hash, expires_at, created_by, channel)
     VALUES ($1, $2, $3, NOW() + ($4 || ' hours')::interval, $5, $6)
     RETURNING id, expires_at`,
    [userId, type, hashToken(raw), String(hours), createdBy, channel],
  );
  return { id: String(rows[0].id), url: `${env.APP_URL}${path}#token=${raw}`, expires_at: rows[0].expires_at };
};

// createdBy es null cuando lo pide el propio usuario desde "¿Olvidaste tu contraseña?"
export const createPasswordReset = (client, userId, createdBy = null) =>
  createLink(client, 'password_reset', userId, createdBy);

// Crea la invitación y la prepara para el canal elegido (WhatsApp, copiar enlace...).
// El canal ya debe estar validado y, si lo necesita, la persona debe tener celular.
export const createInvitation = async (client, userId, createdBy, channelId) => {
  const channel = getChannel(channelId);
  if (!channel) throw new Error(`Canal de invitación desconocido: ${channelId}`);

  const { rows } = await client.query(
    `SELECT p.name, p.phone, u.email, s.name AS school_name
       FROM users u
       LEFT JOIN people p ON p.id = u.fk_people_id
       LEFT JOIN school s ON s.id = p.fk_school_id
      WHERE u.id = $1`,
    [userId],
  );
  const recipient = { name: rows[0]?.name ?? null, email: rows[0]?.email ?? null, phone: rows[0]?.phone ?? null };
  if (channel.requiresPhone && !recipient.phone) {
    throw Object.assign(new Error('La persona no tiene celular'), { code: 'NO_PHONE' });
  }

  const link = await createLink(client, 'invitation', userId, createdBy, channel.id);
  const delivery = await channel.deliver({
    url: link.url, expiresAt: link.expires_at, recipient, schoolName: rows[0]?.school_name ?? null,
  });
  return { id: link.id, expires_at: link.expires_at, channel: channel.id, status: 'pendiente', ...delivery, url: link.url };
};
