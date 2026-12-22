// Sección de cada matrícula. El grado y el nivel se deducen de la sección
// (sections.fk_degrees), así nunca quedan un grado y una sección incoherentes.
// - Las matrículas existentes quedan sin sección (NULL) y se completan al editarlas;
//   la API exige sección en toda matrícula nueva o editada.
// - Si se borra una sección, sus matrículas quedan sin sección (no se pierden).

export const up = (pgm) => {
  pgm.sql(`
    ALTER TABLE enrollment
      ADD COLUMN fk_section_id INTEGER REFERENCES sections(id) ON DELETE SET NULL;
    CREATE INDEX enrollment_section_idx ON enrollment (fk_section_id);
  `);
};

export const down = (pgm) => {
  pgm.sql(`
    DROP INDEX IF EXISTS enrollment_section_idx;
    ALTER TABLE enrollment DROP COLUMN IF EXISTS fk_section_id;
  `);
};
