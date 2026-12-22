// Marca de cada colegio para personalizar la interfaz:
// - primary_color: color primario en HEX (#RRGGBB, mayúsculas). NULL = color de EDUSIS+.
//   El frontend lo oscurece si no tiene contraste suficiente con texto blanco.
// - logo / logo_mime: imagen subida por el colegio, guardada en la base (sin servicios externos).
//   Solo PNG, JPG o WebP de hasta 200 KB; el servidor verifica el contenido real del archivo.
//   SVG no se acepta: puede llevar scripts.
// - logo_updated_at: cuándo se cambió el logo.

export const up = (pgm) => {
  pgm.sql(`
    ALTER TABLE school
      ADD COLUMN primary_color CHAR(7) CHECK (primary_color ~ '^#[0-9A-F]{6}$'),
      ADD COLUMN logo BYTEA CHECK (logo IS NULL OR octet_length(logo) <= 204800),
      ADD COLUMN logo_mime VARCHAR(20) CHECK (logo_mime IN ('image/png', 'image/jpeg', 'image/webp')),
      ADD COLUMN logo_updated_at TIMESTAMPTZ,
      ADD CONSTRAINT school_logo_complete CHECK ((logo IS NULL) = (logo_mime IS NULL));
  `);
};

export const down = (pgm) => {
  pgm.sql(`
    ALTER TABLE school
      DROP CONSTRAINT school_logo_complete,
      DROP COLUMN logo_updated_at,
      DROP COLUMN logo_mime,
      DROP COLUMN logo,
      DROP COLUMN primary_color;
  `);
};
