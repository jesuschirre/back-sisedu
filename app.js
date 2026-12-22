import { db } from './config/db.js';
import { env } from './config/env.js';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { requireAuth, requireSuperadmin, scopeToSchool } from './middleware/auth.js';
import { permit, requirePermission } from './middleware/permissions.js';

// Importar las rutas
import authRoutes from './routers/controllerAuth.js';
import schoolRoutes from './routers/controllerScool.js';
import userRoutes from './routers/controllerUser.js';
import platformRoutes, { actAsSchool } from './routers/controllerPlatform.js';
import { subscriptionGuard, requireModule } from './middleware/suscripcion.js';
import suscripcionesRoutes from './routers/controllerSuscripciones.js';
import suscripcionColegioRoutes from './routers/controllerSuscripcionColegio.js';
import apoderadoRoutes from './routers/controllerApoderado.js';
import libretaRoutes from './routers/controllerLibreta.js';
import avisosRoutes from './routers/controllerAvisos.js';
import pagosRoutes from './routers/controllerPagos.js';
import cobrosRoutes from './routers/controllerCobros.js';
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
import brandingRoutes from './routers/controllerBranding.js';
import teacherSubjectsRoutes from './routers/controllerTeacher_subjects.js';
import enrollmentRoutes from './routers/controllerEnrollment.js';
import evaluationPeriodRoutes from './routers/controllerEvaluation_periods.js';
import gradesRoutes from './routers/controllerGrades.js';
import attendanceRoutes from './routers/controllerAttendance.js';
import docenteRoutes from './routers/controllerDocente.js';

// Crear la aplicación (el servidor se inicia en server.js)
const app = express();

// Detrás de un proxy (Netlify) la IP real llega en X-Forwarded-For.
// TRUST_PROXY = número de proxies delante del servidor (0 en local).
app.set('trust proxy', env.TRUST_PROXY);

// No revelar que el servidor usa Express
app.disable('x-powered-by');

// Cabeceras de seguridad HTTP
app.use(helmet());

// CORS: solo los orígenes de CORS_ORIGINS; credentials para la cookie del refresh token
app.use(cors({
  origin: env.CORS_ORIGINS,
  credentials: true,
}));

// Parsear JSON con límite de tamaño para evitar cuerpos gigantes
app.use(express.json({ limit: '100kb' }));

// Leer cookies (para el refresh token)
app.use(cookieParser());

// Crear las rutas De peticiones HTTP
// Rutas públicas de autenticación
app.use('/api/auth', authRoutes);

// A partir de aquí todo exige sesión.
// scopeToSchool fija el colegio al del usuario: el cliente no puede pedir datos de otro.
// permit('modulo') exige además el permiso del módulo según el método (ver/crear/editar/eliminar).
// subscriptionGuard: si el colegio está en solo lectura por la suscripción, solo deja leer.
const tenant = [requireAuth, scopeToSchool, subscriptionGuard];

app.use('/api/schools', requireAuth, subscriptionGuard, permit('colegio'), schoolRoutes); // el control por colegio está dentro
app.use('/api/branding', requireAuth, subscriptionGuard, brandingRoutes); // logo y color del colegio del usuario; editar exige colegio.editar
app.use('/api/permission', requireAuth, permissionRoutes); // catálogo global
app.use('/api/module', requireAuth, moduleRoutes);         // catálogo global

// Panel de plataforma: solo superadmin. Colegios (alta, estado, roles base) y, para un colegio
// concreto, sus usuarios y roles con las mismas rutas y validaciones que usa el propio colegio.
const platform = [requireAuth, requireSuperadmin];
app.use('/api/platform/schools/:schoolId/users', platform, actAsSchool, scopeToSchool, userRoutes);
app.use('/api/platform/schools/:schoolId/roles', platform, actAsSchool, scopeToSchool, rolRoutes);
app.use('/api/platform/suscripciones', platform, suscripcionesRoutes); // planes, facturas, pagos y estado de cada colegio
app.use('/api/platform', platform, platformRoutes);

// Suscripción del propio colegio: sin subscriptionGuard, para que siempre pueda ver sus facturas y pagar
app.use('/api/suscripcion', requireAuth, scopeToSchool, suscripcionColegioRoutes);

app.use('/api/users', tenant, permit('usuarios'), userRoutes);
app.use('/api/students', tenant, permit('estudiantes'), studentRoutes);
app.use('/api/teachers', tenant, permit('profesores'), teacherRoutes);
app.use('/api/parents', tenant, permit('apoderados'), parentRoutes);
app.use('/api/staff', tenant, permit('personal'), staffRoutes);
app.use('/api/rol', tenant, permit('roles'), rolRoutes);
app.use('/api/peoplesta', tenant, peopleStaRoutes); // solo conteos para el panel: basta la sesión
app.use('/api/rolsta', tenant, permit('roles'), RolStaRoutes);

app.use('/api/level', tenant, permit('niveles'), levelRoutes);
app.use('/api/degrees', tenant, permit('grados'), degreesRoutes);
// Lista corta de años académicos para el selector de cada pantalla (sin permiso propio: solo nombres)
app.get('/api/periodos-opciones', tenant, async (req, res, next) => {
  try {
    const { rows } = await db.query(
      `SELECT id, name, year, status FROM academic_periods WHERE fk_school_id = $1
        ORDER BY year DESC NULLS LAST, start_date DESC NULLS LAST, id DESC`,
      [req.auth.schoolId],
    );
    res.status(200).json({ data: rows });
  } catch (err) {
    next(err);
  }
});
app.use('/api/periodos', tenant, permit('periodos'), periodosRoutes);
app.use('/api/courses', tenant, permit('cursos'), coursesRoutes);
app.use('/api/sections', tenant, permit('secciones'), sectionsRoutes);
app.use('/api/teachersubjects', tenant, permit('asignaciones'), teacherSubjectsRoutes);
app.use('/api/enrollment', tenant, permit('matriculas'), enrollmentRoutes);
app.use('/api/evaluation-periods', tenant, permit('periodos'), evaluationPeriodRoutes);
app.use('/api/grades', tenant, permit('calificaciones'), gradesRoutes);
app.use('/api/attendance', tenant, permit('asistencias'), attendanceRoutes);
app.use('/api/docente', tenant, docenteRoutes);
app.use('/api/pagos', tenant, requireModule('pagos'), pagosRoutes); // cada ruta exige su permiso pagos.*
app.use('/api/cobros', tenant, requireModule('pagos'), permit('cobros'), cobrosRoutes);
app.use('/api/avisos', tenant, requireModule('comunicaciones'), avisosRoutes); // cada ruta exige su permiso; /mios es para todos
app.use('/api/libreta', tenant, requireModule('libretas'), requirePermission('calificaciones.ver'), libretaRoutes);
app.use('/api/apoderado', tenant, apoderadoRoutes); // inicio del apoderado: solo sus hijos // inicio del docente: solo sus secciones

// Cualquier otra ruta de la API
app.use('/api', (req, res) => res.status(404).json({ error: 'Ruta no encontrada' }));


// Manejo de errores no controlados: no filtrar detalles internos al cliente
app.use((err, req, res, next) => {
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'El cuerpo de la petición es demasiado grande' });
  }
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'JSON inválido' });
  }
  console.error('❌ Error no controlado:', err);
  res.status(500).json({ error: 'Error interno del servidor' });
});

export default app;
