// Reglas para que un colegio nunca se quede sin quien lo administre.
//
// - Rol de sistema (rol.is_system): el administrador del colegio. Tiene todos los permisos
//   siempre (ver getUserPermissions) y no se puede editar ni eliminar por la API.
// - Permisos críticos: gestionar roles y usuarios. Nadie se los puede quitar a sí mismo
//   ni a su propio rol.
// - Administrador activo: usuario activo con el rol de sistema. Cada colegio debe tener al menos uno.
// El superadmin de la plataforma se asigna solo por BD o script (npm run create-superadmin).

export const CRITICAL_PERMISSIONS = [
  'roles.ver', 'roles.crear', 'roles.editar', 'roles.eliminar',
  'usuarios.ver', 'usuarios.crear', 'usuarios.editar', 'usuarios.eliminar',
];

export const SYSTEM_ROLE_ERROR = { error: 'El rol de administrador del colegio no se puede editar ni eliminar' };
export const OWN_CRITICAL_ERROR = {
  error: 'No puedes quitarte permisos críticos (gestionar roles y usuarios) a ti mismo ni a tu propio rol',
};
export const OWN_ROLE_DELETE_ERROR = { error: 'No puedes eliminar tu propio rol' };
export const LAST_ADMIN_ERROR = {
  error: 'El colegio debe tener al menos un administrador activo. Asigna el rol de administrador a otra persona antes de hacer este cambio',
};

export const isSystemRole = async (client, rolId) => {
  const { rows } = await client.query(`SELECT is_system FROM rol WHERE id = $1`, [rolId]);
  return rows[0]?.is_system === true;
};

// ¿El usuario tiene este rol?
export const userHasRole = async (client, userId, rolId) => {
  const { rowCount } = await client.query(
    `SELECT 1 FROM user_rol WHERE fk_user_id = $1 AND fk_rol_id = $2`, [userId, rolId],
  );
  return rowCount > 0;
};

// Ids de los permisos críticos que tiene ahora el rol y que no estarían en la nueva lista
export const criticalPermissionsRemoved = async (client, rolId, newPermissionIds) => {
  const { rows } = await client.query(
    `SELECT p.id
       FROM rol_permission rp JOIN permission p ON p.id = rp.fk_permission_id
      WHERE rp.fk_rol_id = $1 AND p.codigo = ANY($2::text[]) AND NOT (p.id = ANY($3::int[]))`,
    [rolId, CRITICAL_PERMISSIONS, newPermissionIds.map(Number)],
  );
  return rows.map((r) => r.id);
};

// Administradores activos del colegio, sin contar a excludeUserId
export const countActiveAdmins = async (client, schoolId, excludeUserId = null) => {
  const { rows } = await client.query(
    `SELECT COUNT(DISTINCT u.id)::int AS n
       FROM users u
       JOIN people p ON p.id = u.fk_people_id
       JOIN user_rol ur ON ur.fk_user_id = u.id
       JOIN rol r ON r.id = ur.fk_rol_id AND r.is_system AND r.fk_school_id = p.fk_school_id
      WHERE p.fk_school_id = $1 AND u.state = 'activo' AND ($2::int IS NULL OR u.id <> $2)`,
    [schoolId, excludeUserId],
  );
  return rows[0].n;
};

// ¿Es hoy un administrador activo de su colegio?
export const isActiveAdmin = async (client, userId, schoolId) => {
  const { rowCount } = await client.query(
    `SELECT 1
       FROM users u
       JOIN people p ON p.id = u.fk_people_id
       JOIN user_rol ur ON ur.fk_user_id = u.id
       JOIN rol r ON r.id = ur.fk_rol_id AND r.is_system AND r.fk_school_id = p.fk_school_id
      WHERE u.id = $1 AND p.fk_school_id = $2 AND u.state = 'activo'`,
    [userId, schoolId],
  );
  return rowCount > 0;
};

// true si quitar a este usuario como administrador activo dejaría al colegio sin ninguno
export const wouldLeaveSchoolWithoutAdmin = async (client, userId, schoolId) =>
  (await isActiveAdmin(client, userId, schoolId)) && (await countActiveAdmins(client, schoolId, userId)) === 0;
