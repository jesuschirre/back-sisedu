import { Router } from 'express';
import { db } from '../config/db.js';
import { validate, checkIdParam } from '../middleware/validate.js';
import { refsBelongToSchool, INVALID_REFERENCE } from '../utils/tenant.js';
import { audit, recomputeDiscounts } from '../utils/pagos.js';
import { discountSchema, feeConceptSchema, paymentPlanSchema, studentDiscountSchema } from '../validation/schemas.js';

// Configuración de cobros: conceptos, planes de pago y descuentos. Montado con permit('cobros'):
// GET = cobros.ver, POST = cobros.crear, PUT = cobros.editar, DELETE = cobros.eliminar.
const router = Router();
router.param('id', checkIdParam);
router.param('studentId', checkIdParam);
router.param('sdId', checkIdParam);

const withTx = async (fn) => {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

const DUP_CONCEPT = { error: 'Ya existe un concepto con ese nombre' };

// ─── Conceptos ───────────────────────────────────────────────────────────────

router.get('/conceptos', async (req, res, next) => {
  try {
    const { rows } = await db.query(
      `SELECT fc.id, fc.name, fc.active,
              (EXISTS (SELECT 1 FROM charges c WHERE c.fk_concept_id = fc.id)
               OR EXISTS (SELECT 1 FROM payment_plan_items i WHERE i.fk_concept_id = fc.id)) AS in_use
         FROM fee_concepts fc WHERE fc.fk_school_id = $1 ORDER BY fc.active DESC, fc.name`,
      [req.auth.schoolId],
    );
    res.json({ data: rows });
  } catch (err) { next(err); }
});

router.post('/conceptos', validate(feeConceptSchema), async (req, res, next) => {
  try {
    const { rows } = await db.query(
      `INSERT INTO fee_concepts (fk_school_id, name, active) VALUES ($1, $2, $3) RETURNING id`,
      [req.auth.schoolId, req.body.name, req.body.active],
    );
    res.status(201).json({ message: 'Concepto creado', id: rows[0].id });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json(DUP_CONCEPT);
    next(err);
  }
});

router.put('/conceptos/:id', validate(feeConceptSchema), async (req, res, next) => {
  try {
    const { rowCount } = await db.query(
      `UPDATE fee_concepts SET name = $1, active = $2 WHERE id = $3 AND fk_school_id = $4`,
      [req.body.name, req.body.active, req.params.id, req.auth.schoolId],
    );
    if (!rowCount) return res.status(404).json({ error: 'Concepto no encontrado' });
    res.json({ message: 'Concepto actualizado' });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json(DUP_CONCEPT);
    next(err);
  }
});

router.delete('/conceptos/:id', async (req, res, next) => {
  try {
    const { rows } = await db.query(
      `SELECT EXISTS (SELECT 1 FROM charges WHERE fk_concept_id = $1)
              OR EXISTS (SELECT 1 FROM payment_plan_items WHERE fk_concept_id = $1) AS in_use
         FROM fee_concepts WHERE id = $1 AND fk_school_id = $2`,
      [req.params.id, req.auth.schoolId],
    );
    if (!rows.length) return res.status(404).json({ error: 'Concepto no encontrado' });
    if (rows[0].in_use) return res.status(409).json({ error: 'Este concepto ya se usa en planes o cargos. Desactívalo en lugar de eliminarlo.' });
    await db.query(`DELETE FROM fee_concepts WHERE id = $1 AND fk_school_id = $2`, [req.params.id, req.auth.schoolId]);
    res.json({ message: 'Concepto eliminado' });
  } catch (err) { next(err); }
});

// ─── Planes de pago ──────────────────────────────────────────────────────────

const PLAN_SELECT = `
  SELECT pl.id, pl.name, pl.fk_academic_period_id, ap.name AS period_name, pl.fk_level_id, l.name AS level_name,
         pl.fk_degree_id, d.name AS degree_name, dl.name AS degree_level_name, pl.active,
         (SELECT COUNT(*)::int FROM charges c JOIN payment_plan_items i ON i.id = c.fk_plan_item_id WHERE i.fk_plan_id = pl.id) AS charges_count,
         (SELECT COALESCE(json_agg(json_build_object('id', i.id, 'fk_concept_id', i.fk_concept_id, 'concept_name', fc.name,
                    'label', i.label, 'amount', i.amount, 'due_date', to_char(i.due_date, 'YYYY-MM-DD')) ORDER BY i.due_date, i."order", i.id), '[]')
            FROM payment_plan_items i JOIN fee_concepts fc ON fc.id = i.fk_concept_id WHERE i.fk_plan_id = pl.id) AS items
    FROM payment_plans pl
    JOIN academic_periods ap ON ap.id = pl.fk_academic_period_id
    LEFT JOIN levels l ON l.id = pl.fk_level_id
    LEFT JOIN degrees d ON d.id = pl.fk_degree_id
    LEFT JOIN levels dl ON dl.id = d.fk_levels`;

router.get('/planes', async (req, res, next) => {
  try {
    const period = req.query.period && /^\d+$/.test(req.query.period) ? Number(req.query.period) : null;
    const { rows } = await db.query(
      `${PLAN_SELECT} WHERE pl.fk_school_id = $1 AND ($2::int IS NULL OR pl.fk_academic_period_id = $2)
        ORDER BY ap.year DESC NULLS LAST, pl.active DESC, pl.name`,
      [req.auth.schoolId, period],
    );
    res.json({ data: rows });
  } catch (err) { next(err); }
});

const planRefsOk = async (client, schoolId, b) => {
  if (!(await refsBelongToSchool(client, schoolId, { academic_periods: b.fk_academic_period_id, levels: b.fk_level_id, degrees: b.fk_degree_id }))) return false;
  const conceptIds = [...new Set(b.items.map((i) => i.fk_concept_id))];
  const { rows } = await client.query(
    `SELECT COUNT(*)::int AS n FROM fee_concepts WHERE fk_school_id = $1 AND id = ANY($2::int[])`,
    [schoolId, conceptIds],
  );
  return rows[0].n === conceptIds.length;
};

const insertItems = async (client, planId, items) => {
  let order = 0;
  for (const it of items) {
    await client.query(
      `INSERT INTO payment_plan_items (fk_plan_id, fk_concept_id, label, amount, due_date, "order") VALUES ($1, $2, $3, $4, $5, $6)`,
      [planId, it.fk_concept_id, it.label, it.amount, it.due_date, order++],
    );
  }
};

router.post('/planes', validate(paymentPlanSchema), async (req, res, next) => {
  try {
    const id = await withTx(async (client) => {
      if (!(await planRefsOk(client, req.auth.schoolId, req.body))) return null;
      const b = req.body;
      const { rows } = await client.query(
        `INSERT INTO payment_plans (fk_school_id, name, fk_academic_period_id, fk_level_id, fk_degree_id, active)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [req.auth.schoolId, b.name, b.fk_academic_period_id, b.fk_level_id, b.fk_degree_id, b.active],
      );
      await insertItems(client, rows[0].id, b.items);
      return rows[0].id;
    });
    if (!id) return res.status(400).json(INVALID_REFERENCE);
    res.status(201).json({ message: 'Plan creado', id });
  } catch (err) { next(err); }
});

// Si el plan ya generó cargos, solo se puede cambiar el nombre y si está activo:
// cambiar sus cuotas dejaría cargos sin su cuota de origen.
router.put('/planes/:id', validate(paymentPlanSchema), async (req, res, next) => {
  try {
    const out = await withTx(async (client) => {
      const plan = (await client.query(
        `SELECT pl.id, pl.fk_academic_period_id, pl.fk_level_id, pl.fk_degree_id,
                (SELECT COUNT(*)::int FROM charges c JOIN payment_plan_items i ON i.id = c.fk_plan_item_id WHERE i.fk_plan_id = pl.id) AS used
           FROM payment_plans pl WHERE pl.id = $1 AND pl.fk_school_id = $2 FOR UPDATE`,
        [req.params.id, req.auth.schoolId],
      )).rows[0];
      if (!plan) return { status: 404, body: { error: 'Plan no encontrado' } };
      if (!(await planRefsOk(client, req.auth.schoolId, req.body))) return { status: 400, body: INVALID_REFERENCE };
      const b = req.body;
      if (plan.used > 0) {
        await client.query(`UPDATE payment_plans SET name = $1, active = $2 WHERE id = $3`, [b.name, b.active, plan.id]);
        return { status: 200, body: { message: 'Plan actualizado. Sus cuotas no cambiaron porque ya generó cargos.', items_locked: true } };
      }
      await client.query(
        `UPDATE payment_plans SET name = $1, fk_academic_period_id = $2, fk_level_id = $3, fk_degree_id = $4, active = $5 WHERE id = $6`,
        [b.name, b.fk_academic_period_id, b.fk_level_id, b.fk_degree_id, b.active, plan.id],
      );
      await client.query(`DELETE FROM payment_plan_items WHERE fk_plan_id = $1`, [plan.id]);
      await insertItems(client, plan.id, b.items);
      return { status: 200, body: { message: 'Plan actualizado' } };
    });
    res.status(out.status).json(out.body);
  } catch (err) { next(err); }
});

router.delete('/planes/:id', async (req, res, next) => {
  try {
    const plan = (await db.query(
      `SELECT (SELECT COUNT(*)::int FROM charges c JOIN payment_plan_items i ON i.id = c.fk_plan_item_id WHERE i.fk_plan_id = pl.id) AS used
         FROM payment_plans pl WHERE pl.id = $1 AND pl.fk_school_id = $2`,
      [req.params.id, req.auth.schoolId],
    )).rows[0];
    if (!plan) return res.status(404).json({ error: 'Plan no encontrado' });
    if (plan.used) return res.status(409).json({ error: 'Este plan ya generó cargos. Desactívalo en lugar de eliminarlo.' });
    await db.query(`DELETE FROM payment_plans WHERE id = $1 AND fk_school_id = $2`, [req.params.id, req.auth.schoolId]);
    res.json({ message: 'Plan eliminado' });
  } catch (err) { next(err); }
});

// ─── Descuentos ──────────────────────────────────────────────────────────────

router.get('/descuentos', async (req, res, next) => {
  try {
    const { rows } = await db.query(
      `SELECT d.id, d.name, d.type, d.value, d.fk_concept_id, fc.name AS concept_name, d.active,
              (SELECT COUNT(*)::int FROM student_discounts sd WHERE sd.fk_discount_id = d.id) AS assigned
         FROM discounts d LEFT JOIN fee_concepts fc ON fc.id = d.fk_concept_id
        WHERE d.fk_school_id = $1 ORDER BY d.active DESC, d.name`,
      [req.auth.schoolId],
    );
    res.json({ data: rows });
  } catch (err) { next(err); }
});

const conceptOk = (schoolId, conceptId) =>
  conceptId ? db.query(`SELECT 1 FROM fee_concepts WHERE id = $1 AND fk_school_id = $2`, [conceptId, schoolId]).then((r) => r.rowCount > 0) : true;

router.post('/descuentos', validate(discountSchema), async (req, res, next) => {
  try {
    const b = req.body;
    if (!(await conceptOk(req.auth.schoolId, b.fk_concept_id))) return res.status(400).json(INVALID_REFERENCE);
    const { rows } = await db.query(
      `INSERT INTO discounts (fk_school_id, name, type, value, fk_concept_id, active) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [req.auth.schoolId, b.name, b.type, b.value, b.fk_concept_id, b.active],
    );
    res.status(201).json({ message: 'Descuento creado', id: rows[0].id });
  } catch (err) { next(err); }
});

// Editar un descuento no cambia los cargos ya generados (solo los que se generen después).
router.put('/descuentos/:id', validate(discountSchema), async (req, res, next) => {
  try {
    const b = req.body;
    if (!(await conceptOk(req.auth.schoolId, b.fk_concept_id))) return res.status(400).json(INVALID_REFERENCE);
    const { rowCount } = await db.query(
      `UPDATE discounts SET name = $1, type = $2, value = $3, fk_concept_id = $4, active = $5 WHERE id = $6 AND fk_school_id = $7`,
      [b.name, b.type, b.value, b.fk_concept_id, b.active, req.params.id, req.auth.schoolId],
    );
    if (!rowCount) return res.status(404).json({ error: 'Descuento no encontrado' });
    res.json({ message: 'Descuento actualizado' });
  } catch (err) { next(err); }
});

router.delete('/descuentos/:id', async (req, res, next) => {
  try {
    const d = (await db.query(
      `SELECT (SELECT COUNT(*)::int FROM student_discounts WHERE fk_discount_id = d.id) AS assigned
         FROM discounts d WHERE d.id = $1 AND d.fk_school_id = $2`,
      [req.params.id, req.auth.schoolId],
    )).rows[0];
    if (!d) return res.status(404).json({ error: 'Descuento no encontrado' });
    if (d.assigned) return res.status(409).json({ error: 'Este descuento está asignado a estudiantes. Desactívalo o quítalo primero de cada estudiante.' });
    await db.query(`DELETE FROM discounts WHERE id = $1 AND fk_school_id = $2`, [req.params.id, req.auth.schoolId]);
    res.json({ message: 'Descuento eliminado' });
  } catch (err) { next(err); }
});

// ─── Descuentos de un estudiante ─────────────────────────────────────────────

const studentOk = (schoolId, studentId) => refsBelongToSchool(db, schoolId, { student: studentId });

router.get('/alumnos/:studentId/descuentos', async (req, res, next) => {
  try {
    if (!(await studentOk(req.auth.schoolId, req.params.studentId))) return res.status(404).json({ error: 'Estudiante no encontrado' });
    const { rows } = await db.query(
      `SELECT sd.id, sd.fk_discount_id, d.name, d.type, d.value, fc.name AS concept_name, sd.fk_academic_period_id, ap.name AS period_name
         FROM student_discounts sd
         JOIN discounts d ON d.id = sd.fk_discount_id
         LEFT JOIN fee_concepts fc ON fc.id = d.fk_concept_id
         JOIN academic_periods ap ON ap.id = sd.fk_academic_period_id
        WHERE sd.fk_school_id = $1 AND sd.fk_student_id = $2
        ORDER BY ap.year DESC NULLS LAST, d.name`,
      [req.auth.schoolId, req.params.studentId],
    );
    res.json({ data: rows });
  } catch (err) { next(err); }
});

// Asignar o quitar un descuento recalcula los cargos de ese periodo que aún no tienen pagos.
router.post('/alumnos/:studentId/descuentos', validate(studentDiscountSchema), async (req, res, next) => {
  try {
    const { fk_discount_id, fk_academic_period_id } = req.body;
    const schoolId = req.auth.schoolId;
    if (!(await studentOk(schoolId, req.params.studentId))) return res.status(404).json({ error: 'Estudiante no encontrado' });
    const okDiscount = (await db.query(`SELECT 1 FROM discounts WHERE id = $1 AND fk_school_id = $2 AND active`, [fk_discount_id, schoolId])).rowCount;
    if (!okDiscount || !(await refsBelongToSchool(db, schoolId, { academic_periods: fk_academic_period_id }))) return res.status(400).json(INVALID_REFERENCE);
    const updated = await withTx(async (client) => {
      await client.query(
        `INSERT INTO student_discounts (fk_school_id, fk_student_id, fk_discount_id, fk_academic_period_id, created_by)
         VALUES ($1, $2, $3, $4, $5)`,
        [schoolId, req.params.studentId, fk_discount_id, fk_academic_period_id, req.auth.userId],
      );
      await audit(client, { schoolId, userId: req.auth.userId, action: 'descuento_asignado', detail: { student_id: Number(req.params.studentId), discount_id: fk_discount_id, period_id: fk_academic_period_id }, ip: req.ip });
      return recomputeDiscounts(client, { schoolId, studentId: Number(req.params.studentId), periodId: fk_academic_period_id });
    });
    res.status(201).json({ message: 'Descuento asignado', cargos_actualizados: updated });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'El estudiante ya tiene ese descuento en ese periodo' });
    next(err);
  }
});

router.delete('/alumnos/:studentId/descuentos/:sdId', async (req, res, next) => {
  try {
    const schoolId = req.auth.schoolId;
    const updated = await withTx(async (client) => {
      const { rows } = await client.query(
        `DELETE FROM student_discounts WHERE id = $1 AND fk_student_id = $2 AND fk_school_id = $3 RETURNING fk_academic_period_id, fk_discount_id`,
        [req.params.sdId, req.params.studentId, schoolId],
      );
      if (!rows.length) return null;
      await audit(client, { schoolId, userId: req.auth.userId, action: 'descuento_quitado', detail: { student_id: Number(req.params.studentId), discount_id: rows[0].fk_discount_id }, ip: req.ip });
      return recomputeDiscounts(client, { schoolId, studentId: Number(req.params.studentId), periodId: rows[0].fk_academic_period_id });
    });
    if (updated === null) return res.status(404).json({ error: 'Descuento del estudiante no encontrado' });
    res.json({ message: 'Descuento quitado', cargos_actualizados: updated });
  } catch (err) { next(err); }
});

export default router;
