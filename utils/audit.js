import { db } from '../config/db.js';

// Registra un evento de autenticación. Nunca guarda contraseñas, tokens ni correos intentados.
// Un fallo al auditar no debe romper el login, así que solo se reporta en consola.
export const logAuthEvent = async ({ event, success, userId = null, schoolId = null, req, metadata = null }, client = db) => {
  try {
    await client.query(
      `INSERT INTO auth_audit_log (fk_user_id, fk_school_id, event, success, ip, user_agent, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        userId,
        schoolId,
        event,
        success,
        req?.ip?.slice(0, 45) ?? null,
        req?.get?.('user-agent')?.slice(0, 255) ?? null,
        metadata,
      ],
    );
  } catch (error) {
    console.error('⚠️ No se pudo registrar el evento de auditoría:', error.message);
  }
};
