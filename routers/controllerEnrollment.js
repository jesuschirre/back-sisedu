import { Router } from 'express';
import { refsBelongToSchool, INVALID_REFERENCE } from "../utils/tenant.js";
import { db } from '../config/db.js';
import { validate, checkIdParam } from '../middleware/validate.js';
import { enrollmentCreateSchema, enrollmentUpdateSchema } from '../validation/schemas.js';
import { periodFromQuery } from '../utils/periodFilter.js';
import { generateChargesForEnrollment } from '../utils/pagos.js';

const router = Router();
router.param('id', checkIdParam);

// La sección debe ser del colegio y del mismo periodo que la matrícula.
// El grado y el nivel se deducen de la sección.
const checkSection = async (schoolId, sectionId, periodId) => {
	const { rows } = await db.query(
		'SELECT fk_academic_period_id FROM sections WHERE id = $1 AND fk_school_id = $2',
		[sectionId, schoolId]
	);
	if (rows.length === 0) return INVALID_REFERENCE;
	if (rows[0].fk_academic_period_id !== null && Number(rows[0].fk_academic_period_id) !== Number(periodId)) {
		return { error: 'La sección elegida pertenece a otro periodo académico' };
	}
	return null;
};

// Un estudiante solo puede tener una matrícula por periodo.
const DUPLICATE = { error: 'Este estudiante ya está matriculado en este periodo' };
const isDuplicate = async (schoolId, studentId, periodId, exceptId = null) => {
	const { rowCount } = await db.query(
		`SELECT 1 FROM enrollment
		  WHERE fk_school_id = $1 AND fk_student_id = $2 AND fk_academic_periods = $3
		    AND ($4::int IS NULL OR id <> $4)`,
		[schoolId, studentId, periodId, exceptId]
	);
	return rowCount > 0;
};

router.get('/', async (req, res) => {
	try {
		const { fk_school_id } = req.query;
		if (!fk_school_id) return res.status(400).json({ error: "Falta fk_school_id" });
		const period = periodFromQuery(req, res);
		if (period === undefined) return;

		const result = await db.query(`SELECT
					e.id,
					e.date,
					e.status,
					e.fk_school_id,
					e.fk_student_id,
					e.fk_academic_periods,
					e.fk_section_id,
					p.name AS student_name,
					p.dni AS student_dni,
					ap.name AS period_name,
					sec.name AS section_name,
					d.name AS degree_name,
					l.name AS level_name
				FROM enrollment e
				INNER JOIN student s ON e.fk_student_id = s.id
				INNER JOIN people p ON s.fk_people_id = p.id
				INNER JOIN academic_periods ap ON e.fk_academic_periods = ap.id
				LEFT JOIN sections sec ON e.fk_section_id = sec.id
				LEFT JOIN degrees d ON sec.fk_degrees = d.id
				LEFT JOIN levels l ON d.fk_levels = l.id
				WHERE e.fk_school_id = $1 AND ($2::int IS NULL OR e.fk_academic_periods = $2)
				ORDER BY e.id DESC;`,
			[fk_school_id, period]
		);

		res.status(200).json({ data: result.rows });
	} catch (error) {
		console.error('Error al obtener las matriculas:', error);
		res.status(500).json({ error: 'Error interno del servidor' });
	}
});

router.get('/:id', async (req, res) => {
	try {
		const { fk_school_id } = req.query;
		if (!fk_school_id) return res.status(400).json({ error: 'Falta fk_school_id' });

		const result = await db.query(
			'SELECT * FROM enrollment WHERE id = $1 AND fk_school_id = $2;',
			[req.params.id, fk_school_id]
		);

		if (result.rowCount === 0) {
			return res.status(404).json({ error: 'Matricula no encontrada' });
		}

		res.status(200).json({ data: result.rows[0] });
	} catch (error) {
		console.error('Error al obtener la matricula:', error);
		res.status(500).json({ error: 'Error interno del servidor' });
	}
});

router.post('/', validate(enrollmentCreateSchema), async (req, res) => {
	try {
		const { date, status, fk_school_id, fk_student_id, fk_academic_periods, fk_section_id } = req.body;

		if (!date || !fk_school_id || !fk_student_id || !fk_academic_periods || !fk_section_id) {
			return res.status(400).json({ error: 'Faltan datos obligatorios' });
		}
		if (!(await refsBelongToSchool(db, req.auth.schoolId, { student: fk_student_id, academic_periods: fk_academic_periods }))) {
			return res.status(400).json(INVALID_REFERENCE);
		}
		const sectionError = await checkSection(req.auth.schoolId, fk_section_id, fk_academic_periods);
		if (sectionError) return res.status(400).json(sectionError);
		if (await isDuplicate(req.auth.schoolId, fk_student_id, fk_academic_periods)) return res.status(409).json(DUPLICATE);

		// La matrícula y sus cargos del año (según el plan de pagos) se crean juntos
		const client = await db.connect();
		let result;
		let cargos;
		try {
			await client.query('BEGIN');
			result = await client.query(`
				INSERT INTO enrollment (date, status, fk_school_id, fk_student_id, fk_academic_periods, fk_section_id)
				VALUES ($1, $2, $3, $4, $5, $6)
				RETURNING *;
			`, [date, status, fk_school_id, fk_student_id, fk_academic_periods, fk_section_id]);
			// Sin el módulo de pagos en el plan del colegio no se generan cuotas
			const conPagos = !req.subscription || req.subscription.modules.includes('pagos');
			cargos = !conPagos
				? { created: 0, plan: null, reason: 'El plan del colegio no incluye el módulo de pagos' }
				: String(status).toLowerCase() === 'activo'
				? await generateChargesForEnrollment(client, { schoolId: req.auth.schoolId, enrollmentId: result.rows[0].id, userId: req.auth.userId })
				: { created: 0, plan: null, reason: 'La matrícula no está activa' };
			await client.query('COMMIT');
		} catch (err) {
			await client.query('ROLLBACK');
			throw err;
		} finally {
			client.release();
		}

		res.status(201).json({
			message: 'Matricula creada con exito',
			data: result.rows[0],
			cargos: { creados: cargos.created, plan: cargos.plan?.name ?? null, motivo: cargos.reason ?? null },
		});
	} catch (error) {
		console.error('Error al crear la matricula:', error);
		res.status(500).json({ error: 'Error interno del servidor' });
	}
});

router.put('/:id', validate(enrollmentUpdateSchema), async (req, res) => {
	try {
		const { date, status, fk_student_id, fk_academic_periods, fk_section_id } = req.body;

		if (!date || !fk_student_id || !fk_academic_periods || !status || !fk_section_id) {
			return res.status(400).json({ error: 'Faltan datos obligatorios' });
		}
		if (!(await refsBelongToSchool(db, req.auth.schoolId, { student: fk_student_id, academic_periods: fk_academic_periods }))) {
			return res.status(400).json(INVALID_REFERENCE);
		}
		const sectionError = await checkSection(req.auth.schoolId, fk_section_id, fk_academic_periods);
		if (sectionError) return res.status(400).json(sectionError);
		if (await isDuplicate(req.auth.schoolId, fk_student_id, fk_academic_periods, Number(req.params.id))) return res.status(409).json(DUPLICATE);

		const result = await db.query(`
			UPDATE enrollment
			SET date = $1, status = $2, fk_student_id = $3, fk_academic_periods = $4, fk_section_id = $5
			WHERE id = $6 AND fk_school_id = $7
			RETURNING *;
		`, [date, status, fk_student_id, fk_academic_periods, fk_section_id, req.params.id, req.auth.schoolId]);

		if (result.rowCount === 0) {
			return res.status(404).json({ error: 'Matricula no encontrada' });
		}

		res.status(200).json({
			message: 'Matricula actualizada con exito',
			data: result.rows[0]
		});
	} catch (error) {
		console.error('Error al actualizar la matricula:', error);
		res.status(500).json({ error: 'Error interno del servidor' });
	}
});

router.delete('/:id', async (req, res) => {
	try {
		const result = await db.query(
			'DELETE FROM enrollment WHERE id = $1 AND fk_school_id = $2 RETURNING *;',
			[req.params.id, req.auth.schoolId]
		);

		if (result.rowCount === 0) {
			return res.status(404).json({ error: 'Matricula no encontrada' });
		}

		res.status(200).json({
			message: 'Matricula eliminada con exito',
			data: result.rows[0]
		});
	} catch (error) {
		console.error('Error al eliminar la matricula:', error);
		res.status(500).json({ error: 'Error interno del servidor' });
	}
});

export default router;
