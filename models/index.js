import { CreateSchool } from './school.js';
import { CreatePeople } from './people.js';
import { CreateUser } from './user.js';
import { CreateStudent } from './student.js';
import { CreateTeacher } from './teacher.js';
import { CreateParent } from './parent.js';
import { CreateStudentParent } from './student_parent.js';
import { CreateStaff } from './staff.js';
import { CreateRol } from './rol.js';
import { CreateUserRol } from './user_role.js';
import { CreatePermission } from './permission.js';
import { CreateRolPermission } from './role_permission.js';
import { CreateModule } from './module.js';
import { CreateExtraUserPermission } from './extra_user_permission.js';
import { CreateLevels } from './levels.js';
import { CreateDegrees } from './degrees.js';
import { CreateAcademicPeriods } from './academic_periods.js';
import { CreateCourses } from './courses.js';
import { CreateSections } from './sections.js';
import { CreateTeacherSubjects } from './teacher_subjects.js';
import { CreateEnrollment } from './enrollment.js';
import { CreateEvaluationPeriods } from './evaluation_periods.js';
import { CreateGrades } from './grades.js';
import { CreateAttendance } from './attendance.js';

export const initDB = async () => {
    try {
        console.log("Iniciando la creación de tablas...");

        // Tablas principales (Sin llaves foráneas)
        await CreateSchool();
        await CreatePeople();
        await CreateRol();
        await CreatePermission();
        await CreateModule();

        // Tablas secundarias (Dependen de people principalmente)
        await CreateUser();
        await CreateStudent();
        await CreateTeacher();
        await CreateParent();
        await CreateStaff();

        // Tablas intermedias (Relaciones de muchos a muchos)
        await CreateStudentParent();
        await CreateUserRol();
        await CreateRolPermission();
        await CreateExtraUserPermission();

        // Estructura académica
        await CreateLevels();
        await CreateDegrees();
        await CreateAcademicPeriods();
        await CreateCourses();
        await CreateSections();
        await CreateTeacherSubjects();
        
        await CreateGrades();
        await CreateAttendance();

        // Matricula
        await CreateEnrollment();
        
        // Calificaciones y asistencia
        await CreateEvaluationPeriods();
        await CreateGrades();
        await CreateAttendance();

        console.log("✅ Todas las tablas fueron creadas o verificadas con éxito.");
    } catch (error) {
        console.error("❌ Error durante la inicialización de la base de datos:", error);
    }
};