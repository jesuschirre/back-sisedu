import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { db } from "./config/db.js";
import { initDB } from "./models/index.js";

// Importar las rutas
import schoolRoutes from './routers/controllerScool.js';
import userRoutes from './routers/controllerUser.js';
import studentRoutes from './routers/controllerStudent.js';
import teacherRoutes from './routers/controllerTeacher.js';
import parentRoutes from './routers/controllerParent.js';
import staffRoutes from './routers/controllerStaff.js';
import rolRoutes from './routers/controllerRol.js';
import permissionRoutes from './routers/controllerPermission.js';
import moduleRoutes from './routers/controllerModule.js';
import peopleStaRoutes from './routers/ControllerPersonasEstadisticas.js';
import RolStaRoutes from './routers/controllerPermiStad.js';

import levelRoutes from './routers/controllerLevels.js';
import degreesRoutes from './routers/controllerDegrees.js';
import periodosRoutes from './routers/controllerAcademic_periods.js';
import coursesRoutes from './routers/controllerCourses.js';
import sectionsRoutes from './routers/controllerSections.js';
import teacherSubjectsRoutes from './routers/controllerTeacher_subjects.js';
import enrollmentRoutes from './routers/controllerEnrollment.js';
import evaluationPeriodRoutes from './routers/controllerEvaluation_periods.js';
import gradesRoutes from './routers/controllerGrades.js';
import attendanceRoutes from './routers/controllerAttendance.js';

// Crear una variable para el servidor
const app = express();
const port = process.env.PORT || 3000;

// Middleware para CORS configurarlo en un futuro para produccion
app.use(cors());

// Middleware para parsear JSON
app.use(express.json());

// Crear las rutas De peticiones HTTP
app.use('/api/schools', schoolRoutes);  
app.use('/api/users', userRoutes);  
app.use('/api/students', studentRoutes);  
app.use('/api/teachers', teacherRoutes);  
app.use('/api/parents', parentRoutes);  
app.use('/api/staff', staffRoutes);  
app.use('/api/rol', rolRoutes);  
app.use('/api/permission', permissionRoutes);  
app.use('/api/module', moduleRoutes);  
app.use('/api/peoplesta', peopleStaRoutes); 
app.use('/api/rolsta', RolStaRoutes );  

app.use('/api/level', levelRoutes );
app.use('/api/degrees', degreesRoutes );
app.use('/api/periodos', periodosRoutes );
app.use('/api/courses', coursesRoutes );
app.use('/api/sections', sectionsRoutes );
app.use('/api/teachersubjects', teacherSubjectsRoutes );
app.use('/api/enrollment', enrollmentRoutes );
app.use('/api/evaluation-periods', evaluationPeriodRoutes );
app.use('/api/grades', gradesRoutes );
app.use('/api/attendance', attendanceRoutes );


// Iniciar el servidor
const serverRun = async () => {
  // Crear las tablas
  await initDB();
  // Iniciar el servidorre
  app.listen(port, () => {
    console.log(`Servidor Express corriendo en el puerto ${port}`);
  });
}

serverRun();