import { Router } from 'express';
import { db } from '../config/db.js';

const router = Router();

router.get('/', async (req, res) => {
	try {
		const { fk_school_id } = req.query;
		if (!fk_school_id) return res.status(400).json({ error: "Falta fk_school_id" });
		
		const result = await db.query(`SELECT 
					e.id,
					e.fk_student_id,
					e.date,
					e.status,
					e.fk_school_id,
					e.fk_student_id,
					e.fk_academic_periods,
					p.name AS student_name,
					p.dni AS student_dni,
					ap.name AS period_name
				FROM enrollment e
				INNER JOIN student s 
					ON e.fk_student_id = s.id
				INNER JOIN people p  
					ON s.fk_people_id = p.id
				INNER JOIN academic_periods ap 
					ON e.fk_academic_periods = ap.id
				WHERE e.fk_school_id = $1 
				ORDER BY e.id DESC;`,
			[fk_school_id]
		);

		res.status(200).json({
			data: result.rows
		});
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

		res.status(200).json({
			data: result.rows[0]
		});
	} catch (error) {
		console.error('Error al obtener la matricula:', error);
		res.status(500).json({ error: 'Error interno del servidor' });
	}
});

router.post('/', async (req, res) => {
	try {
		const { date, status, fk_school_id, fk_student_id, fk_academic_periods } = req.body;

		if (!date || !fk_school_id || !fk_student_id || !fk_academic_periods) {
			return res.status(400).json({ error: 'Faltan datos obligatorios' });
		}

		const result = await db.query(`
			INSERT INTO enrollment (date, status, fk_school_id, fk_student_id, fk_academic_periods)
			VALUES ($1, $2, $3, $4, $5)
			RETURNING *;
		`, [date, status, fk_school_id, fk_student_id, fk_academic_periods]);

		res.status(201).json({
			message: 'Matricula creada con exito',
			data: result.rows[0]
		});
	} catch (error) {
		console.error('Error al crear la matricula:', error);
		res.status(500).json({ error: 'Error interno del servidor' });
	}
});

router.put('/:id', async (req, res) => {
	try {
		const { date, status, fk_school_id, fk_student_id, fk_academic_periods } = req.body;

		if (!date || !fk_student_id || !fk_academic_periods ||  !status) {
			return res.status(400).json({ error: 'Faltan datos obligatorios' });
		}

		const result = await db.query(`
			UPDATE enrollment
			SET date = $1, status = $2, fk_student_id = $3, fk_academic_periods = $4
			WHERE id = $5
			RETURNING *;
		`, [date, status, fk_student_id, fk_academic_periods, req.params.id]);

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
			'DELETE FROM enrollment WHERE id = $1 RETURNING *;',
			[req.params.id]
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
