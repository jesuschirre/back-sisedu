// Seguridad de autenticación:
// - users: login por correo, superadmin, bloqueo por intentos, control de sesiones
// - refresh_tokens: sesiones (hash del token, rotación y revocación)
// - auth_tokens: tokens de un solo uso (invitación, recuperación, verificación)
// - auth_audit_log: auditoría de eventos de autenticación

export const up = (pgm) => {
  pgm.sql(`
    ALTER TABLE users
      ADD COLUMN email VARCHAR(254),
      ADD COLUMN is_superadmin BOOLEAN NOT NULL DEFAULT false,
      ADD COLUMN failed_login_attempts INTEGER NOT NULL DEFAULT 0,
      ADD COLUMN locked_until TIMESTAMPTZ,
      ADD COLUMN password_changed_at TIMESTAMPTZ,
      ADD COLUMN email_verified_at TIMESTAMPTZ,
      ADD COLUMN created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

    -- Un usuario invitado aún no tiene contraseña
    ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;

    -- Correo único sin distinguir mayúsculas
    CREATE UNIQUE INDEX users_email_lower_key ON users (LOWER(email));

    -- Copiar el correo que ya tienen en people
    UPDATE users u
       SET email = LOWER(TRIM(p.email))
      FROM people p
     WHERE p.id = u.fk_people_id
       AND p.email IS NOT NULL
       AND TRIM(p.email) <> '';

    CREATE TABLE refresh_tokens (
      id BIGSERIAL PRIMARY KEY,
      fk_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash CHAR(64) NOT NULL UNIQUE,          -- SHA-256 en hex, nunca el token
      family_id UUID NOT NULL,                      -- misma sesión a través de rotaciones
      expires_at TIMESTAMPTZ NOT NULL,
      revoked_at TIMESTAMPTZ,
      replaced_by_id BIGINT REFERENCES refresh_tokens(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_ip VARCHAR(45),
      user_agent VARCHAR(255)
    );
    CREATE INDEX refresh_tokens_user_idx ON refresh_tokens (fk_user_id);
    CREATE INDEX refresh_tokens_family_idx ON refresh_tokens (family_id);

    CREATE TABLE auth_tokens (
      id BIGSERIAL PRIMARY KEY,
      fk_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type VARCHAR(30) NOT NULL
        CHECK (type IN ('invitation', 'password_reset', 'email_verification')),
      token_hash CHAR(64) NOT NULL UNIQUE,
      expires_at TIMESTAMPTZ NOT NULL,
      used_at TIMESTAMPTZ,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX auth_tokens_user_type_idx ON auth_tokens (fk_user_id, type);

    CREATE TABLE auth_audit_log (
      id BIGSERIAL PRIMARY KEY,
      fk_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      fk_school_id INTEGER REFERENCES school(id) ON DELETE SET NULL,
      event VARCHAR(50) NOT NULL,                   -- p. ej. login_success, login_failed
      success BOOLEAN NOT NULL,
      ip VARCHAR(45),
      user_agent VARCHAR(255),
      metadata JSONB,                               -- sin contraseñas ni tokens
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX auth_audit_log_user_idx ON auth_audit_log (fk_user_id, created_at DESC);
    CREATE INDEX auth_audit_log_created_idx ON auth_audit_log (created_at DESC);
  `);
};

export const down = (pgm) => {
  pgm.sql(`
    DROP TABLE IF EXISTS auth_audit_log;
    DROP TABLE IF EXISTS auth_tokens;
    DROP TABLE IF EXISTS refresh_tokens;
    DROP INDEX IF EXISTS users_email_lower_key;
    ALTER TABLE users
      DROP COLUMN IF EXISTS email,
      DROP COLUMN IF EXISTS is_superadmin,
      DROP COLUMN IF EXISTS failed_login_attempts,
      DROP COLUMN IF EXISTS locked_until,
      DROP COLUMN IF EXISTS password_changed_at,
      DROP COLUMN IF EXISTS email_verified_at,
      DROP COLUMN IF EXISTS created_at;
  `);
};
