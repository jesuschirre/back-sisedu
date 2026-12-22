// Avisos del colegio.
// - Cada aviso va a todo el colegio, solo a apoderados, solo a personal y docentes, o a una sección.
// - Permisos nuevos avisos.ver/crear/editar/eliminar:
//   el rol de sistema (director) los recibe todos; los roles "administrativo", todos; los "docente", solo ver.

const CODES = [
  ['avisos.ver', 'Ver avisos'],
  ['avisos.crear', 'Crear avisos'],
  ['avisos.editar', 'Editar avisos'],
  ['avisos.eliminar', 'Eliminar avisos'],
];
const list = (codes) => codes.map((c) => `'${c}'`).join(', ');

export const up = (pgm) => {
  pgm.sql(`
    CREATE TABLE announcements (
      id SERIAL PRIMARY KEY,
      fk_school_id INTEGER NOT NULL REFERENCES school(id) ON DELETE CASCADE,
      title VARCHAR(150) NOT NULL,
      body TEXT NOT NULL,
      important BOOLEAN NOT NULL DEFAULT false,
      audience VARCHAR(20) NOT NULL DEFAULT 'todos'
        CHECK (audience IN ('todos', 'apoderados', 'personal', 'seccion')),
      fk_section_id INTEGER REFERENCES sections(id) ON DELETE CASCADE,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ,
      CONSTRAINT announcements_section_audience CHECK ((audience = 'seccion') = (fk_section_id IS NOT NULL))
    );
    CREATE INDEX announcements_school_created ON announcements (fk_school_id, created_at DESC);
  `);

  pgm.sql(`
    INSERT INTO permission (codigo, name) VALUES
    ${CODES.map(([c, n]) => `('${c}', '${n}')`).join(', ')}
    ON CONFLICT (codigo) DO NOTHING
  `);

  const grant = (where, codes) => pgm.sql(`
    INSERT INTO rol_permission (fk_rol_id, fk_permission_id, fk_school_id)
    SELECT r.id, p.id, r.fk_school_id
      FROM rol r CROSS JOIN permission p
     WHERE (${where}) AND p.codigo IN (${list(codes)})
    ON CONFLICT DO NOTHING
  `);
  grant(`r.is_system OR LOWER(r.name) = 'administrativo'`, CODES.map(([c]) => c));
  grant(`LOWER(r.name) = 'docente'`, ['avisos.ver']);
};

export const down = (pgm) => {
  pgm.sql(`DROP TABLE announcements`);
  pgm.sql(`DELETE FROM permission WHERE codigo IN (${list(CODES.map(([c]) => c))})`);
};
