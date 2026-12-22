// Envío de invitaciones por canales (WhatsApp manual, copiar enlace, y otros en el futuro).
// - people.phone: celular de la persona, guardado ya normalizado a formato internacional (51XXXXXXXXX).
// - auth_tokens.channel: canal por el que se envió el enlace (lo valida el código: la lista de
//   canales vive en channels/index.js, así un canal nuevo no exige otra migración).
// - auth_tokens.sent_at: cuándo el administrador lo envió (abrió WhatsApp o copió el enlace).
// - auth_tokens.revoked_at: anulado por el administrador o porque se generó uno nuevo.
//   Antes se usaba used_at para anular; desde ahora used_at solo significa "se usó".
// - Vista invitations: las invitaciones con su estado (pendiente, usada, expirada, revocada).
//   El estado se calcula al leer porque "expirada" depende de la hora actual.

export const up = (pgm) => {
  pgm.sql(`
    ALTER TABLE people ADD COLUMN phone VARCHAR(20);

    ALTER TABLE auth_tokens
      ADD COLUMN channel VARCHAR(30) CHECK (channel ~ '^[a-z_]+$'),
      ADD COLUMN sent_at TIMESTAMPTZ,
      ADD COLUMN revoked_at TIMESTAMPTZ;

    CREATE VIEW invitations AS
      SELECT t.id, t.fk_user_id, t.channel, t.created_by, t.created_at, t.sent_at,
             t.used_at, t.expires_at, t.revoked_at,
             CASE
               WHEN t.revoked_at IS NOT NULL THEN 'revocada'
               WHEN t.used_at IS NOT NULL THEN 'usada'
               WHEN t.expires_at <= NOW() THEN 'expirada'
               ELSE 'pendiente'
             END AS status
        FROM auth_tokens t
       WHERE t.type = 'invitation';
  `);
};

export const down = (pgm) => {
  pgm.sql(`
    DROP VIEW IF EXISTS invitations;
    UPDATE auth_tokens SET used_at = COALESCE(used_at, revoked_at) WHERE revoked_at IS NOT NULL;
    ALTER TABLE auth_tokens DROP COLUMN revoked_at, DROP COLUMN sent_at, DROP COLUMN channel;
    ALTER TABLE people DROP COLUMN phone;
  `);
};
