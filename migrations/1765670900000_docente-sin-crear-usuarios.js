// El rol "docente" heredó el antiguo permiso '2121' (crear.users), hoy 'usuarios.crear'.
// Un docente no debe crear usuarios: se le quita en todos los colegios.

export const up = (pgm) => {
  pgm.sql(`
    DELETE FROM rol_permission rp
     USING rol r, permission p
     WHERE rp.fk_rol_id = r.id AND rp.fk_permission_id = p.id
       AND LOWER(r.name) = 'docente' AND p.codigo = 'usuarios.crear'
  `);
};

export const down = (pgm) => {
  pgm.sql(`
    INSERT INTO rol_permission (fk_rol_id, fk_permission_id, fk_school_id)
    SELECT r.id, p.id, r.fk_school_id
      FROM rol r CROSS JOIN permission p
     WHERE LOWER(r.name) = 'docente' AND p.codigo = 'usuarios.crear'
    ON CONFLICT DO NOTHING
  `);
};
