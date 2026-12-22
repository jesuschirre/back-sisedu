import { Router } from "express";
import { db } from "../config/db.js";
import { checkIdParam } from '../middleware/validate.js';

const router = Router();
router.param('id', checkIdParam);
// Obtener estadísticas y conteos generales por Escuela
router.get("/", async (req, res) => {
    try {
        const { fk_school_id } = req.query;

        if (!fk_school_id) {
            return res.status(400).json({ error: "Falta el parámetro fk_school_id en la URL" });
        }
        
        const queryPeople = `
            SELECT count(*) FROM people WHERE fk_school_id = $1
        `;
        
        const queryUsers = `
            SELECT count(*) 
            FROM people AS t1 
            INNER JOIN users AS t2 ON t1.id = t2.fk_people_id 
            WHERE t1.fk_school_id = $1
        `;

        const queryStudents = `
            SELECT count(*) 
            FROM people AS t1 
            INNER JOIN student AS t2 ON t1.id = t2.fk_people_id 
            WHERE t1.fk_school_id = $1
        `;

        const queryTeachers = `
            SELECT count(*) 
            FROM people AS t1 
            INNER JOIN teacher AS t2 ON t1.id = t2.fk_people_id 
            WHERE t1.fk_school_id = $1
        `;

        const queryParents = `
            SELECT count(*) 
            FROM people AS t1 
            INNER JOIN parent AS t2 ON t1.id = t2.fk_people_id 
            WHERE t1.fk_school_id = $1
        `;

        const queryStaff = `
            SELECT count(*) 
            FROM people AS t1 
            INNER JOIN staff AS t2 ON t1.id = t2.fk_people_id 
            WHERE t1.fk_school_id = $1
        `;

        const queryLevels = `
            SELECT count(*) FROM levels WHERE fk_school_id = $1
        `;

        const queryDegrees = `
            SELECT count(*) FROM degrees WHERE fk_school_id = $1
        `;

        const queryAcademicPeriods = `
            SELECT count(*) FROM academic_periods WHERE fk_school_id = $1
        `;

        const queryCourses = `
            SELECT count(*) FROM courses WHERE fk_school_id = $1
        `;

        const queryEnrollments = `
            SELECT count(*) FROM enrollment WHERE fk_school_id = $1
        `;

        const queryGrades = `
            SELECT count(*) FROM calificaciones WHERE fk_school_id = $1
        `;

        const queryAttendance = `
            SELECT count(*) FROM asistencias WHERE fk_school_id = $1
        `;

        // Ejecutar todas las consultas en paralelo
        const [
            resPeople, 
            resUsers, 
            resStudents, 
            resTeachers, 
            resParents, 
            resStaff,
            resLevels,
            resDegrees,
            resAcademicPeriods,
            resCourses,
            resEnrollments,
            resGrades,
            resAttendance
        ] = await Promise.all([
            db.query(queryPeople, [fk_school_id]),
            db.query(queryUsers, [fk_school_id]),
            db.query(queryStudents, [fk_school_id]),
            db.query(queryTeachers, [fk_school_id]),
            db.query(queryParents, [fk_school_id]),
            db.query(queryStaff, [fk_school_id]),
            db.query(queryLevels, [fk_school_id]),
            db.query(queryDegrees, [fk_school_id]),
            db.query(queryAcademicPeriods, [fk_school_id]),
            db.query(queryCourses, [fk_school_id]),
            db.query(queryEnrollments, [fk_school_id]),
            db.query(queryGrades, [fk_school_id]),
            db.query(queryAttendance, [fk_school_id])
        ]);

        // Formatear y enviar la respuesta (parseInt porque PostgreSQL devuelve los COUNT como strings)
        res.status(200).json({
            data: {
                total_people: parseInt(resPeople.rows[0].count),
                total_users: parseInt(resUsers.rows[0].count),
                total_students: parseInt(resStudents.rows[0].count),
                total_teachers: parseInt(resTeachers.rows[0].count),
                total_parents: parseInt(resParents.rows[0].count),
                total_staff: parseInt(resStaff.rows[0].count),
                total_levels: parseInt(resLevels.rows[0].count),
                total_degrees: parseInt(resDegrees.rows[0].count),
                total_academic_periods: parseInt(resAcademicPeriods.rows[0].count),
                total_courses: parseInt(resCourses.rows[0].count),
                total_enrollments: parseInt(resEnrollments.rows[0].count),
                total_grades: parseInt(resGrades.rows[0].count),
                total_attendance: parseInt(resAttendance.rows[0].count)
            }
        });

    } catch (error) {
        console.error("❌ Error al obtener las estadísticas:", error);
        res.status(500).json({ error: "Error interno del servidor" });
    }
});

export default router;