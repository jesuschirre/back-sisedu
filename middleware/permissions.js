import { db } from '../config/db.js';

// La acción sale del método HTTP: GET = ver, POST = crear, PUT/PATCH = editar, DELETE = eliminar
const ACTION_BY_METHOD = {
  GET: 'ver', HEAD: 'ver', POST: 'crear', PUT: 'editar', PATCH: 'editar', DELETE: 'eliminar',
};

// Permisos efectivos de un usuario:
//   (permisos de sus roles en su propio colegio  ∪  permisos extra "conceder")  −  permisos extra "denegar"
// Un "denegar" siempre gana. Los roles de otro colegio nunca cuentan.
// Excepción: quien tiene el rol de sistema (administrador del colegio) tiene todo el catálogo, siempre.
export const getUserPermissions = async (userId, schoolId, client = db) => {
  const { rows } = await client.query(
    `SELECT p.codigo
       FROM permission p
      WHERE EXISTS (SELECT 1 FROM user_rol ur JOIN rol r ON r.id = ur.fk_rol_id
                     WHERE ur.fk_user_id = $1 AND r.fk_school_id = $2 AND r.is_system)
         OR ((
              EXISTS (SELECT 1
                        FROM user_rol ur
                        JOIN rol r ON r.id = ur.fk_rol_id
                        JOIN rol_permission rp ON rp.fk_rol_id = r.id
                       WHERE ur.fk_user_id = $1 AND r.fk_school_id = $2 AND rp.fk_permission_id = p.id)
           OR EXISTS (SELECT 1 FROM extra_user_permission e
                       WHERE e.fk_user_id = $1 AND e.fk_permission_id = p.id AND e.tipo = 'conceder')
            )
        AND NOT EXISTS (SELECT 1 FROM extra_user_permission e
                         WHERE e.fk_user_id = $1 AND e.fk_permission_id = p.id AND e.tipo = 'denegar'))
      ORDER BY p.codigo`,
    [userId, schoolId],
  );
  return rows.map((r) => r.codigo);
};

// Exige el permiso "<modulo>.<acción>" según el método de la petición. Va después de requireAuth.
// El superadmin pasa siempre.
export const permit = (moduleName) => async (req, res, next) => {
  try {
    if (req.auth.isSuperadmin) return next();

    const action = ACTION_BY_METHOD[req.method];
    if (!action) return res.status(405).json({ error: 'Método no permitido' });

    req.auth.permissions ??= await getUserPermissions(req.auth.userId, req.auth.schoolId);
    if (!req.auth.permissions.includes(`${moduleName}.${action}`)) {
      return res.status(403).json({ error: 'No tienes permiso para realizar esta acción' });
    }
    return next();
  } catch (err) {
    return next(err);
  }
};

// Exige un permiso concreto, cuando la acción no sale del método HTTP
// (ej. borrar el logo es "editar" el colegio, no "eliminar" el colegio). El superadmin pasa siempre.
export const requirePermission = (codigo) => async (req, res, next) => {
  try {
    if (req.auth.isSuperadmin) return next();
    req.auth.permissions ??= await getUserPermissions(req.auth.userId, req.auth.schoolId);
    if (!req.auth.permissions.includes(codigo)) {
      return res.status(403).json({ error: 'No tienes permiso para realizar esta acción' });
    }
    return next();
  } catch (err) {
    return next(err);
  }
};

// Anti-escalada: nadie puede dar permisos que él mismo no tiene.
// Devuelve true si todos los permisos indicados están entre los del usuario (o es superadmin).
export const actorHasPermissionIds = async (auth, permissionIds, client = db) => {
  if (auth.isSuperadmin || permissionIds.length === 0) return true;
  const own = await getUserPermissions(auth.userId, auth.schoolId, client);
  const { rows } = await client.query(
    `SELECT count(*)::int AS n FROM permission WHERE id = ANY($1::int[]) AND NOT (codigo = ANY($2::text[]))`,
    [permissionIds.map(Number), own],
  );
  return rows[0].n === 0;
};

// Igual, para asignar un rol: todos los permisos del rol deben estar entre los del usuario
export const actorCanAssignRole = async (auth, rolId, client = db) => {
  const { rows } = await client.query(
    `SELECT fk_permission_id FROM rol_permission WHERE fk_rol_id = $1`,
    [rolId],
  );
  return actorHasPermissionIds(auth, rows.map((r) => r.fk_permission_id), client);
};

export const ESCALATION_ERROR = { error: 'No puedes asignar permisos que tú no tienes' };

// Anti-escalada sobre otra cuenta: solo se puede editar, borrar o restablecer la contraseña
// de alguien cuyos permisos estén todos entre los tuyos. Si no, quien tenga usuarios.editar
// podría cambiarle el correo al director y quedarse con su cuenta.
// targetUserId debe pertenecer al colegio del actor (compruébalo antes).
export const actorCoversUser = async (auth, targetUserId, client = db) => {
  if (auth.isSuperadmin) return true;
  const { rows } = await client.query(`SELECT is_superadmin FROM users WHERE id = $1`, [targetUserId]);
  if (rows[0]?.is_superadmin) return false;
  const [own, target] = await Promise.all([
    getUserPermissions(auth.userId, auth.schoolId, client),
    getUserPermissions(targetUserId, auth.schoolId, client),
  ]);
  return target.every((codigo) => own.includes(codigo));
};

export const TARGET_ESCALATION_ERROR = { error: 'No puedes modificar a un usuario con más permisos que tú' };
