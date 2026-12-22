import { Router } from 'express';
import { db } from '../config/db.js';
import { buildLibreta, LibretaError } from '../utils/libreta.js';

// Libreta de notas de cualquier estudiante del colegio, para el personal con calificaciones.ver
const router = Router();

router.get('/:studentId', async (req, res, next) => {
  const studentId = Number(req.params.studentId);
  const periodId = req.query.period ? Number(req.query.period) : null;
  if (!Number.isInteger(studentId) || studentId <= 0) return res.status(400).json({ error: 'El estudiante no es válido' });
  if (req.query.period && (!Number.isInteger(periodId) || periodId <= 0)) {
    return res.status(400).json({ error: 'El periodo no es válido' });
  }
  try {
    res.status(200).json(await buildLibreta(db, req.auth.schoolId, studentId, periodId));
  } catch (err) {
    if (err instanceof LibretaError) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

export default router;
