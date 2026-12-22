// El nombre de un rol era único en TODA la base: dos colegios no podían tener
// cada uno su rol "director". Ahora es único dentro de cada colegio.

export const up = (pgm) => {
  pgm.sql(`
    ALTER TABLE rol DROP CONSTRAINT IF EXISTS rol_name_key;
    CREATE UNIQUE INDEX rol_school_name_key ON rol (fk_school_id, LOWER(name));
  `);
};

export const down = (pgm) => {
  pgm.sql(`
    DROP INDEX IF EXISTS rol_school_name_key;
    ALTER TABLE rol ADD CONSTRAINT rol_name_key UNIQUE (name);
  `);
};
