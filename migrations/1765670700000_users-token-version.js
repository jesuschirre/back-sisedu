// Versión de credenciales: va dentro del access token. Al cambiar la contraseña se
// incrementa y todos los access tokens anteriores dejan de ser válidos al instante,
// sin comparar fechas entre el reloj del servidor y el de la base de datos.

export const up = (pgm) => {
  pgm.sql(`ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0;`);
};

export const down = (pgm) => {
  pgm.sql(`ALTER TABLE users DROP COLUMN IF EXISTS token_version;`);
};
