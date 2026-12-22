// Fecha de alta de cada colegio, para el panel de plataforma del superadmin.
// Los colegios que ya existen quedan sin fecha (NULL): no se sabe cuándo se crearon.
export const up = (pgm) => {
  pgm.sql(`
    ALTER TABLE school ADD COLUMN created_at TIMESTAMPTZ;
    ALTER TABLE school ALTER COLUMN created_at SET DEFAULT NOW();
  `);
};

export const down = (pgm) => {
  pgm.sql(`ALTER TABLE school DROP COLUMN created_at;`);
};
