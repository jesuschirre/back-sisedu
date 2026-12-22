// Verifica que los ids que manda el cliente pertenezcan al colegio del usuario,
// para que no pueda enlazar (p. ej.) una nota a un estudiante de otro colegio.

const direct = (table) => `SELECT 1 FROM ${table} WHERE id = $1 AND fk_school_id = $2`;
const viaPeople = (table) =>
  `SELECT 1 FROM ${table} t JOIN people p ON p.id = t.fk_people_id WHERE t.id = $1 AND p.fk_school_id = $2`;

// Lista cerrada de tablas: el nombre de la tabla nunca viene del cliente
const CHECKS = {
  levels: direct('levels'),
  degrees: direct('degrees'),
  academic_periods: direct('academic_periods'),
  courses: direct('courses'),
  sections: direct('sections'),
  teacher_subjects: direct('teacher_subjects'),
  enrollment: direct('enrollment'),
  periodos_evaluacion: direct('periodos_evaluacion'),
  calificaciones: direct('calificaciones'),
  asistencias: direct('asistencias'),
  rol: direct('rol'),
  people: direct('people'),
  student: viaPeople('student'),
  teacher: viaPeople('teacher'),
  parent: viaPeople('parent'),
  staff: viaPeople('staff'),
  users: viaPeople('users'),
};

const isEmpty = (v) => v === undefined || v === null || v === '';

// refs: { student: 5, courses: 2, ... }. Los valores vacíos se ignoran.
// Devuelve true solo si todos los ids existen y son del colegio.
export const refsBelongToSchool = async (client, schoolId, refs) => {
  for (const [table, id] of Object.entries(refs)) {
    if (isEmpty(id)) continue;
    const sql = CHECKS[table];
    if (!sql) throw new Error(`Tabla no permitida en refsBelongToSchool: ${table}`);
    if (!/^\d+$/.test(String(id))) return false;
    const { rowCount } = await client.query(sql, [id, schoolId]);
    if (rowCount === 0) return false;
  }
  return true;
};

export const INVALID_REFERENCE = { error: 'Alguno de los datos relacionados no existe en tu colegio' };
