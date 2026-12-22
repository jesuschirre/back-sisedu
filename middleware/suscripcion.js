// Suscripción del colegio: solo lectura por falta de pago y módulos incluidos en el plan.
import { estadoCacheado, MODULO_LABEL } from '../utils/suscripciones.js';

const LECTURA = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Va después de requireAuth y scopeToSchool. Deja el estado en req.subscription y,
 * si el colegio está en solo lectura, rechaza crear, editar o borrar (423).
 * El superadmin no tiene suscripción: pasa siempre.
 */
export const subscriptionGuard = async (req, res, next) => {
  try {
    if (req.auth?.isSuperadmin || !req.auth?.schoolId) return next();
    req.subscription = await estadoCacheado(req.auth.schoolId);
    if (req.subscription.acceso === 'solo_lectura' && !LECTURA.has(req.method)) {
      return res.status(423).json({
        error: 'El colegio está en modo solo lectura por la suscripción. Puede ver y exportar, pero no crear ni editar. Regularice el pago en Suscripción.',
        code: 'SOLO_LECTURA',
      });
    }
    return next();
  } catch (err) {
    return next(err);
  }
};

/** true si el colegio tiene el módulo (la prueba incluye todos). */
export const tieneModulo = (subscription, modulo) => !subscription || subscription.modules.includes(modulo);

/** Bloquea las rutas de un módulo que el plan del colegio no incluye. */
export const requireModule = (modulo) => async (req, res, next) => {
  try {
    if (req.auth?.isSuperadmin || !req.auth?.schoolId) return next();
    const sub = req.subscription ?? await estadoCacheado(req.auth.schoolId);
    if (!tieneModulo(sub, modulo)) {
      return res.status(403).json({ error: `El plan del colegio no incluye el módulo ${MODULO_LABEL[modulo] ?? modulo}`, code: 'MODULO_NO_INCLUIDO' });
    }
    return next();
  } catch (err) {
    return next(err);
  }
};
