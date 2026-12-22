// Roles base que recibe cada colegio nuevo. Cada colegio obtiene su PROPIA copia:
// si un director cambia su rol Docente, los demás colegios no se ven afectados.
//
// Los permisos se describen con una función sobre el código ("modulo.accion"),
// así un permiso nuevo del catálogo se reparte solo según estas reglas.

const PERSONAS = ['estudiantes', 'profesores', 'apoderados', 'personal'];
const ESTRUCTURA = ['niveles', 'grados', 'cursos', 'periodos', 'secciones', 'asignaciones'];

const moduleOf = (codigo) => codigo.split('.')[0];
// Cobranza: solo dirección y secretaría. El rol Docente no ve pagos aunque vea todo lo demás.
const FINANZAS = ['pagos', 'cobros'];
const actionOf = (codigo) => codigo.split('.')[1];

export const ROLE_TEMPLATES = [
  {
    name: 'Director',
    description: 'Administrador del colegio: todos los permisos',
    includes: () => true,
    system: true, // rol de sistema: no se edita ni se elimina, y tiene todo el catálogo siempre
  },
  {
    name: 'Administrativo',
    description: 'Secretaría: personas, matrículas, estructura académica, avisos y caja',
    includes: (codigo) =>
      [...PERSONAS, ...ESTRUCTURA, 'matriculas', 'avisos'].includes(moduleOf(codigo)) ||
      ['calificaciones.ver', 'asistencias.ver', 'pagos.ver', 'pagos.crear', 'pagos.editar', 'cobros.ver'].includes(codigo),
  },
  {
    name: 'Docente',
    description: 'Ve la información del colegio y registra calificaciones y asistencias',
    includes: (codigo) =>
      (actionOf(codigo) === 'ver' && !FINANZAS.includes(moduleOf(codigo))) ||
      ['calificaciones.crear', 'calificaciones.editar', 'asistencias.crear', 'asistencias.editar'].includes(codigo),
  },
  {
    name: 'Apoderado',
    description: 'Padre, madre o apoderado. Sin permisos por ahora',
    includes: () => false,
  },
];

export const DIRECTOR_TEMPLATE = ROLE_TEMPLATES[0].name;

// Crea en el colegio los roles base que le falten (se comparan por nombre, sin distinguir
// mayúsculas). Los roles que ya existen no se tocan. Debe llamarse dentro de una transacción.
// Devuelve { created: [{ id, name }], roles: { [nombreEnMinúsculas]: id } }.
export const applyRoleTemplates = async (client, schoolId) => {
  const { rows: catalog } = await client.query(`SELECT id, codigo FROM permission`);
  const { rows: existing } = await client.query(
    `SELECT id, LOWER(name) AS key, is_system FROM rol WHERE fk_school_id = $1`, [schoolId],
  );
  const hasSystemRole = existing.some((r) => r.is_system);
  const roles = Object.fromEntries(existing.map((r) => [r.key, r.id]));
  const created = [];

  for (const template of ROLE_TEMPLATES) {
    const key = template.name.toLowerCase();
    if (roles[key]) continue;

    const { rows } = await client.query(
      `INSERT INTO rol (name, description, fk_school_id, is_system) VALUES ($1, $2, $3, $4) RETURNING id`,
      [template.name, template.description, schoolId, Boolean(template.system) && !hasSystemRole],
    );
    const rolId = rows[0].id;
    const permissionIds = catalog.filter((p) => template.includes(p.codigo)).map((p) => p.id);
    if (permissionIds.length > 0) {
      await client.query(
        `INSERT INTO rol_permission (fk_rol_id, fk_permission_id, fk_school_id)
         SELECT $1, UNNEST($2::int[]), $3`,
        [rolId, permissionIds, schoolId],
      );
    }
    roles[key] = rolId;
    created.push({ id: rolId, name: template.name });
  }
  return { created, roles };
};
