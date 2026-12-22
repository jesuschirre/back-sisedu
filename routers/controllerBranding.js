// Marca del colegio (logo y color primario) para personalizar la interfaz.
//   GET    /api/branding        cualquier usuario con sesión: la marca de SU colegio
//   PUT    /api/branding        colegio.editar: cambia el color primario
//   PUT    /api/branding/logo   colegio.editar: sube el logo (cuerpo = la imagen, no JSON)
//   DELETE /api/branding/logo   colegio.editar: quita el logo
// El colegio siempre es el del usuario (req.auth.schoolId): nunca se acepta del cliente.

import express, { Router } from 'express';
import { db } from '../config/db.js';
import { requirePermission } from '../middleware/permissions.js';
import { validate } from '../middleware/validate.js';
import { brandingSchema } from '../validation/schemas.js';

const router = Router();

export const LOGO_MAX_BYTES = 200 * 1024;
const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

// Tipo real según los primeros bytes del archivo (no se confía en el Content-Type)
export const detectImageType = (buf) => {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return null;
};

const toBranding = (row) => ({
  name: row?.name ?? 'EDUSIS+',
  primary_color: row?.primary_color ?? null,
  // Data URL: el frontend guarda el token en memoria, así que un <img src="/api/..."> no podría autenticarse
  logo: row?.logo ? `data:${row.logo_mime};base64,${row.logo.toString('base64')}` : null,
  logo_updated_at: row?.logo_updated_at ?? null,
});

const requireSchool = (req, res, next) => {
  if (!req.auth.schoolId) return res.status(400).json({ error: 'Tu usuario no pertenece a un colegio' });
  return next();
};

// El cuerpo llega como bytes solo si el Content-Type es una imagen permitida
const rawLogo = express.raw({ type: LOGO_TYPES, limit: LOGO_MAX_BYTES });
const readLogo = (req, res, next) => rawLogo(req, res, (err) => {
  if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'El logo no puede pesar más de 200 KB' });
  return next(err);
});

router.get('/', async (req, res, next) => {
  try {
    // Superadmin sin colegio: la marca de EDUSIS+
    if (!req.auth.schoolId) return res.json({ data: toBranding(null) });
    const { rows } = await db.query(
      `SELECT name, primary_color, logo, logo_mime, logo_updated_at FROM school WHERE id = $1`,
      [req.auth.schoolId],
    );
    return res.json({ data: toBranding(rows[0]) });
  } catch (err) {
    return next(err);
  }
});

router.put('/', requireSchool, requirePermission('colegio.editar'), validate(brandingSchema), async (req, res, next) => {
  try {
    await db.query(`UPDATE school SET primary_color = $1 WHERE id = $2`, [req.body.primary_color, req.auth.schoolId]);
    return res.json({ message: 'Color actualizado', data: { primary_color: req.body.primary_color } });
  } catch (err) {
    return next(err);
  }
});

router.put('/logo', requireSchool, requirePermission('colegio.editar'), readLogo, async (req, res, next) => {
  try {
    if (!Buffer.isBuffer(req.body)) {
      return res.status(415).json({ error: 'El logo debe ser una imagen PNG, JPG o WebP' });
    }
    const type = detectImageType(req.body);
    if (!type) {
      return res.status(400).json({ error: 'El archivo no es una imagen PNG, JPG o WebP válida' });
    }
    const { rows } = await db.query(
      `UPDATE school SET logo = $1, logo_mime = $2, logo_updated_at = NOW() WHERE id = $3
       RETURNING name, primary_color, logo, logo_mime, logo_updated_at`,
      [req.body, type, req.auth.schoolId],
    );
    return res.json({ message: 'Logo actualizado', data: toBranding(rows[0]) });
  } catch (err) {
    return next(err);
  }
});

router.delete('/logo', requireSchool, requirePermission('colegio.editar'), async (req, res, next) => {
  try {
    await db.query(
      `UPDATE school SET logo = NULL, logo_mime = NULL, logo_updated_at = NOW() WHERE id = $1`,
      [req.auth.schoolId],
    );
    return res.json({ message: 'Logo eliminado' });
  } catch (err) {
    return next(err);
  }
});

export default router;
