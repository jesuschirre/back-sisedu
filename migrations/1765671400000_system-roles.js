// Rol de sistema: el administrador de cada colegio (el rol "director").
// - Tiene siempre todos los permisos del catálogo (también los que se agreguen después).
// - No se puede editar ni eliminar por la API.
// - Como mucho uno por colegio.
// Se marca el rol "director"/"administrador" que ya tiene cada colegio (el más antiguo si hubiera varios)
// y se le devuelven todos los permisos, por si alguien le había quitado alguno.
export const up = (pgm) => {
  pgm.sql(`
    ALTER TABLE rol ADD COLUMN is_system BOOLEAN NOT NULL DEFAULT false;

    UPDATE rol SET is_system = true
     WHERE id IN (
       SELECT DISTINCT ON (fk_school_id) id
         FROM rol
        WHERE LOWER(TRIM(name)) IN ('director', 'administrador')
        ORDER BY fk_school_id, id
     );

    CREATE UNIQUE INDEX rol_one_system_per_school ON rol (fk_school_id) WHERE is_system;

    INSERT INTO rol_permission (fk_rol_id, fk_permission_id, fk_school_id)
    SELECT r.id, p.id, r.fk_school_id
      FROM rol r CROSS JOIN permission p
     WHERE r.is_system
    ON CONFLICT (fk_rol_id, fk_permission_id) DO NOTHING;
  `);
};

export const down = (pgm) => {
  pgm.sql(`
    DROP INDEX IF EXISTS rol_one_system_per_school;
    ALTER TABLE rol DROP COLUMN is_system;
  `);
};
