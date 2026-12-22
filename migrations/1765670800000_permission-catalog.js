// Catálogo de permisos por módulo y acción (ver, crear, editar, eliminar).
// - El permiso antiguo '2121' (crear.users) pasa a ser 'usuarios.crear', conservando su id
//   para que los roles que ya lo tenían lo sigan teniendo.
// - Todo rol llamado "director" recibe todos los permisos (nadie pierde acceso).
// - Todo rol llamado "docente" recibe ver en todo y gestionar calificaciones y asistencias.
// La lista está copiada aquí a propósito: una migración no debe cambiar si cambia el código.

const MODULES = [
  ['usuarios', 'usuarios'],
  ['roles', 'roles'],
  ['estudiantes', 'estudiantes'],
  ['profesores', 'profesores'],
  ['apoderados', 'apoderados'],
  ['personal', 'personal'],
  ['niveles', 'niveles'],
  ['grados', 'grados'],
  ['cursos', 'cursos'],
  ['periodos', 'periodos académicos y de evaluación'],
  ['secciones', 'secciones'],
  ['asignaciones', 'asignaciones de cursos a profesores'],
  ['matriculas', 'matrículas'],
  ['calificaciones', 'calificaciones'],
  ['asistencias', 'asistencias'],
];

const ACTIONS = [
  ['ver', 'Ver'],
  ['crear', 'Crear'],
  ['editar', 'Editar'],
  ['eliminar', 'Eliminar'],
];

const CATALOG = [
  ...MODULES.flatMap(([mod, label]) =>
    ACTIONS.map(([action, verb]) => ({ codigo: `${mod}.${action}`, name: `${verb} ${label}` }))),
  { codigo: 'colegio.ver', name: 'Ver datos del colegio' },
  { codigo: 'colegio.editar', name: 'Editar datos del colegio' },
];

const DOCENTE = [
  ...CATALOG.filter((p) => p.codigo.endsWith('.ver')).map((p) => p.codigo),
  'calificaciones.crear', 'calificaciones.editar', 'calificaciones.eliminar',
  'asistencias.crear', 'asistencias.editar', 'asistencias.eliminar',
];

const sqlList = (codes) => codes.map((c) => `'${c}'`).join(', ');

export const up = (pgm) => {
  pgm.sql(`UPDATE permission SET codigo = 'usuarios.crear', name = 'Crear usuarios' WHERE codigo = '2121'`);

  const values = CATALOG.map((p) => `('${p.codigo}', '${p.name}')`).join(',\n    ');
  pgm.sql(`
    INSERT INTO permission (codigo, name) VALUES
    ${values}
    ON CONFLICT (codigo) DO NOTHING
  `);

  pgm.sql(`
    INSERT INTO rol_permission (fk_rol_id, fk_permission_id, fk_school_id)
    SELECT r.id, p.id, r.fk_school_id
      FROM rol r CROSS JOIN permission p
     WHERE LOWER(r.name) = 'director' AND p.codigo IN (${sqlList(CATALOG.map((p) => p.codigo))})
    ON CONFLICT DO NOTHING
  `);

  pgm.sql(`
    INSERT INTO rol_permission (fk_rol_id, fk_permission_id, fk_school_id)
    SELECT r.id, p.id, r.fk_school_id
      FROM rol r CROSS JOIN permission p
     WHERE LOWER(r.name) = 'docente' AND p.codigo IN (${sqlList(DOCENTE)})
    ON CONFLICT DO NOTHING
  `);
};

export const down = (pgm) => {
  const others = CATALOG.map((p) => p.codigo).filter((c) => c !== 'usuarios.crear');
  pgm.sql(`DELETE FROM permission WHERE codigo IN (${sqlList(others)})`);
  pgm.sql(`UPDATE permission SET codigo = '2121', name = 'crear.users' WHERE codigo = 'usuarios.crear'`);
};
