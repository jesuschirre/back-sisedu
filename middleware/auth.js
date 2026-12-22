import { db } from '../config/db.js';
import { verifyAccessToken } from '../utils/tokens.js';

// Exige un access token válido en "Authorization: Bearer <token>" y comprueba en la BD
// que el usuario y su colegio sigan activos. Deja en req.auth: { userId, schoolId, isSuperadmin }.
export const requireAuth = async (req, res, next) => {
  const header = req.get('authorization') || '';
  const [scheme, token] = header.split(' ');

  if (scheme !== 'Bearer' || !token) {
    return res.status(401).json({ error: 'No autenticado' });
  }

  let payload;
  try {
    payload = verifyAccessToken(token);
  } catch {
    return res.status(401).json({ error: 'Token expirado o inválido' });
  }

  try {
    const { rows } = await db.query(
      `SELECT u.state, u.is_superadmin, u.token_version, p.fk_school_id, s.status AS school_status
         FROM users u
         LEFT JOIN people p ON p.id = u.fk_people_id
         LEFT JOIN school s ON s.id = p.fk_school_id
        WHERE u.id = $1`,
      [payload.sub],
    );
    const user = rows[0];

    const schoolOk = user?.is_superadmin || user?.school_status === 'activo';
    // Un token emitido antes del último cambio de contraseña ya no sirve
    const credentialsChanged = user && payload.tv !== user.token_version;

    if (!user || user.state !== 'activo' || !schoolOk || credentialsChanged) {
      return res.status(401).json({ error: 'Sesión no válida' });
    }

    req.auth = {
      userId: Number(payload.sub),
      // El colegio se toma de la BD, no del token, por si el usuario cambió de colegio
      schoolId: user.fk_school_id ?? null,
      isSuperadmin: user.is_superadmin === true,
    };
    return next();
  } catch (error) {
    return next(error);
  }
};

export const requireSuperadmin = (req, res, next) => {
  if (!req.auth?.isSuperadmin) {
    return res.status(403).json({ error: 'No tienes permiso para esta acción' });
  }
  return next();
};

// Para las rutas con datos de un colegio: el colegio SIEMPRE es el del usuario autenticado.
// Se sobrescribe lo que mande el cliente (fk_school_id / idSchool) para que no pueda pedir otro.
export const scopeToSchool = (req, res, next) => {
  const schoolId = req.auth?.schoolId;
  if (!schoolId) {
    return res.status(403).json({ error: 'Tu usuario no pertenece a ningún colegio' });
  }

  // En Express 5 req.query es de solo lectura: se reemplaza la propiedad completa
  Object.defineProperty(req, 'query', {
    value: { ...req.query, fk_school_id: String(schoolId), idSchool: String(schoolId) },
    writable: true,
    configurable: true,
    enumerable: true,
  });

  if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) {
    req.body.fk_school_id = schoolId;
  }
  return next();
};
