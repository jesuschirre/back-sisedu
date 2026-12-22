import { z } from 'zod';
import { newPasswordSchema } from '../utils/passwordPolicy.js';
import { INVALID_PHONE_MESSAGE, normalizePhone } from '../utils/phone.js';
import { CHANNEL_IDS, DEFAULT_CHANNEL } from '../channels/index.js';

// ---------------------------------------------------------------------------
// Piezas comunes. Aceptan lo que hoy envía el frontend: números como texto y "" en campos vacíos.
// Los límites siguen a las columnas de la base de datos (VARCHAR(150), etc.).

const blankToNull = (v) => (v === '' || v === null || v === undefined ? null : v);
const toStringIfNumber = (v) => (typeof v === 'number' ? String(v) : v);

const text = (label, max = 150) =>
  z.preprocess(toStringIfNumber, z.string({ error: `${label} es obligatorio` })
    .trim()
    .min(1, `${label} es obligatorio`)
    .max(max, `${label} admite como máximo ${max} caracteres`));

const optText = (label, max = 150) =>
  z.preprocess((v) => blankToNull(toStringIfNumber(v)), z.string({ error: `${label} no es válido` })
    .trim()
    .max(max, `${label} admite como máximo ${max} caracteres`)
    .nullable());

const id = (label) =>
  z.coerce.number({ error: `${label} es obligatorio` })
    .int(`${label} no es válido`)
    .positive(`${label} es obligatorio`)
    .max(2147483647, `${label} no es válido`);

const optId = (label) => z.preprocess(blankToNull, id(label).nullable());

const dni = z.preprocess(toStringIfNumber, z.string({ error: 'El DNI es obligatorio' })
  .trim()
  .regex(/^\d{8}$/, 'El DNI debe tener exactamente 8 dígitos'));

const optEmail = (label = 'El correo') =>
  z.preprocess(blankToNull, z.string({ error: `${label} no es válido` })
    .trim()
    .toLowerCase()
    .max(150, `${label} admite como máximo 150 caracteres`)
    .email(`${label} no es válido`)
    .nullable());

const email = (label = 'El correo') =>
  z.string({ error: `${label} es obligatorio` })
    .trim()
    .toLowerCase()
    .min(1, `${label} es obligatorio`)
    .max(150, `${label} admite como máximo 150 caracteres`)
    .email(`${label} no es válido`);

// Fechas "AAAA-MM-DD" (lo que envía un <input type="date">) o ISO completas (lo que devuelve la API)
const DATE_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
const dateString = (label) => z.string({ error: `${label} es obligatoria` })
  .trim()
  .regex(DATE_RE, `${label} no es una fecha válida`)
  .refine((v) => !Number.isNaN(Date.parse(v)), `${label} no es una fecha válida`);
const date = (label) => dateString(label);
const optDate = (label) => z.preprocess(blankToNull, dateString(label).nullable());

// Celular opcional, normalizado a formato internacional (Perú: 51XXXXXXXXX)
const optPhone = z.preprocess(
  (v) => blankToNull(toStringIfNumber(v)),
  z.string({ error: INVALID_PHONE_MESSAGE }).max(30, INVALID_PHONE_MESSAGE).nullable()
    .transform((v, ctx) => {
      if (v === null) return null;
      const phone = normalizePhone(v);
      if (!phone) { ctx.addIssue({ code: 'custom', message: INVALID_PHONE_MESSAGE }); return z.NEVER; }
      return phone;
    }),
);

const channel = z.preprocess(
  (v) => blankToNull(v) ?? DEFAULT_CHANNEL,
  z.enum(CHANNEL_IDS, { error: `El canal debe ser uno de: ${CHANNEL_IDS.join(', ')}` }),
);

const oneOf = (label, values) =>
  z.enum(values, { error: `${label} debe ser uno de: ${values.join(', ')}` });
const optOneOf = (label, values) => z.preprocess(blankToNull, oneOf(label, values).nullable());

// Lo fija scopeToSchool con el colegio del usuario; nunca lo decide el cliente
const schoolFromServer = { fk_school_id: z.any().optional() };

// ---------------------------------------------------------------------------
// Personas

const person = {
  name: text('El nombre'),
  dni,
  email: optEmail(),
  address: optText('La dirección'),
};

export const studentSchema = z.object({
  ...person,
  start_date: optDate('La fecha de ingreso'),
  state: optOneOf('El estado', ['activo', 'inactivo', 'retirado', 'graduado']),
  ...schoolFromServer,
});

export const teacherSchema = z.object({
  ...person,
  hiring_date: optDate('La fecha de contratación'),
  specialty: text('La especialidad'),
  state: optOneOf('El estado', ['activo', 'inactivo', 'jubilado']),
  ...schoolFromServer,
});

export const parentCreateSchema = z.object({
  ...person,
  occupation: optText('La ocupación'),
  studentId: id('El estudiante'),
  ...schoolFromServer,
});

export const parentUpdateSchema = z.object({
  ...person,
  occupation: optText('La ocupación'),
  idStudent: optId('El estudiante'),
  ...schoolFromServer,
});

export const staffSchema = z.object({
  ...person,
  position: text('El cargo'),
  ...schoolFromServer,
});

// ---------------------------------------------------------------------------
// Usuarios y roles

const username = text('El nombre de usuario').pipe(
  z.string().min(3, 'El nombre de usuario debe tener al menos 3 caracteres'),
);

export const userCreateSchema = z.object({
  name: text('El nombre'),
  dni,
  email: email(),
  address: optText('La dirección'),
  username,
  fk_rol: id('El rol'),
  phone: optPhone,
  channel,
  ...schoolFromServer,
}).refine((d) => d.channel !== 'whatsapp' || d.phone, {
  message: 'Para enviar la invitación por WhatsApp escribe el celular', path: ['phone'],
});

// Reenviar invitación: canal y, opcionalmente, un celular nuevo (se guarda en la persona)
export const invitationResendSchema = z.object({ channel, phone: optPhone });

// El administrador avisa que ya envió el enlace (abrió WhatsApp o lo copió)
export const invitationSentSchema = z.object({ channel });

// Crear la cuenta de un apoderado desde su ficha: canal y, si faltan en la ficha, correo y celular
export const parentAccountSchema = z.object({ channel, phone: optPhone, email: optEmail() });

export const userUpdateSchema = z.object({
  name: text('El nombre'),
  dni,
  email: optEmail(),
  address: optText('La dirección'),
  username,
  state: oneOf('El estado', ['activo', 'inactivo', 'bloqueado']),
  fk_rol: optId('El rol'),
  phone: z.undefined().or(optPhone), // si no se envía, el celular no se toca
  // El handler rechaza cualquier contraseña: las ajenas se cambian con un enlace de restablecimiento
  password: z.any().optional(),
  ...schoolFromServer,
});

// Alta de un colegio desde el panel de plataforma (solo superadmin).
// El director recibe una invitación: nadie escribe su contraseña.
export const platformSchoolCreateSchema = z.object({
  nameSchool: text('El nombre del colegio'),
  slugSchool: text('El identificador del colegio').pipe(
    z.string().regex(/^[A-Za-z0-9_-]+$/, 'El identificador del colegio solo admite letras, números, "-" y "_"'),
  ),
  contactEmailSchool: email('El correo del colegio'),
  name: text('El nombre del director'),
  dni,
  email: email('El correo del director'),
  address: optText('La dirección'),
  username,
  phone: optPhone,
  channel,
}).refine((d) => d.channel !== 'whatsapp' || d.phone, {
  message: 'Para enviar la invitación por WhatsApp escribe el celular', path: ['phone'],
});

export const schoolStatusSchema = z.object({
  status: oneOf('El estado', ['activo', 'inactivo']),
});

export const rolSchema = z.object({
  name: text('El nombre del rol'),
  description: optText('La descripción', 255),
  listPermiss: z.array(id('El permiso'), { error: 'listPermiss debe ser una lista de ids de permisos' })
    .max(500, 'listPermiss admite como máximo 500 permisos'),
  ...schoolFromServer,
});

// Solo superadmin
export const moduleSchema = z.object({ name: text('El nombre') });

export const permissionSchema = z.object({
  name: text('El nombre'),
  description: optText('La descripción', 255),
  codigo: text('El código', 50).pipe(
    z.string().regex(/^[a-z0-9_]+(\.[a-z0-9_]+)*$/, 'El código solo admite minúsculas, números, "_" y puntos'),
  ),
});

export const schoolSchema = z.object({
  name: text('El nombre'),
  slug: text('El identificador').pipe(
    z.string().regex(/^[A-Za-z0-9_-]+$/, 'El identificador solo admite letras, números, "-" y "_"'),
  ),
  email: email(),
  status: optOneOf('El estado', ['activo', 'inactivo']),
});

// ---------------------------------------------------------------------------
// Estructura educativa

export const levelCreateSchema = z.object({ name: text('El nombre'), ...schoolFromServer });
export const levelUpdateSchema = levelCreateSchema;

export const degreeCreateSchema = z.object({
  name: text('El nombre'),
  fk_levels: id('El nivel'),
  ...schoolFromServer,
});
export const degreeUpdateSchema = z.object({
  name: text('El nombre'),
  fk_levels: optId('El nivel'),
  ...schoolFromServer,
});

export const courseSchema = z.object({
  name: text('El nombre'),
  description: optText('La descripción', 255),
  ...schoolFromServer,
});

const year = z.coerce.number({ error: 'El año es obligatorio' })
  .int('El año no es válido').min(1900, 'El año no es válido').max(2200, 'El año no es válido');

export const academicPeriodCreateSchema = z.object({
  name: text('El nombre'),
  start_date: optDate('La fecha de inicio'),
  end_date: optDate('La fecha de fin'),
  status: optText('El estado', 50),
  year,
  ...schoolFromServer,
});
export const academicPeriodUpdateSchema = academicPeriodCreateSchema.extend({
  year: z.preprocess(blankToNull, year.nullable()),
});

export const sectionCreateSchema = z.object({
  name: text('El nombre'),
  fk_degrees: id('El grado'),
  fk_academic_period_id: id('El periodo académico'),
  capacity: z.preprocess(blankToNull, z.coerce.number({ error: 'La capacidad no es válida' })
    .int('La capacidad no es válida').min(0, 'La capacidad no es válida').max(10000, 'La capacidad no es válida').nullable()),
  fk_tutor_id: optId('El tutor'),
  ...schoolFromServer,
});
export const sectionUpdateSchema = sectionCreateSchema.extend({
  fk_degrees: optId('El grado'),
  fk_academic_period_id: optId('El periodo académico'),
});

export const teacherSubjectSchema = z.object({
  teacher_id: id('El profesor'),
  course_id: id('El curso'),
  section_id: id('La sección'),
  ...schoolFromServer,
});

export const evaluationPeriodSchema = z.object({
  tipo: oneOf('El tipo', ['bimestre', 'trimestre']),
  start_date: date('La fecha de inicio'),
  end_date: date('La fecha de fin'),
  fk_academic_period_id: id('El periodo académico'),
  ...schoolFromServer,
});

// ---------------------------------------------------------------------------
// Matrículas, calificaciones y asistencias

export const enrollmentCreateSchema = z.object({
  date: date('La fecha'),
  status: optText('El estado', 50),
  fk_student_id: id('El estudiante'),
  fk_academic_periods: id('El periodo académico'),
  fk_section_id: id('La sección'),
  ...schoolFromServer,
});
export const enrollmentUpdateSchema = enrollmentCreateSchema.extend({
  status: text('El estado', 50),
});

export const gradeSchema = z.object({
  fk_student_id: id('El estudiante'),
  fk_course_id: id('El curso'),
  fk_academic_periods: id('El periodo académico'),
  nota: z.coerce.number({ error: 'La nota es obligatoria' })
    .min(0, 'La nota debe estar entre 0 y 20').max(20, 'La nota debe estar entre 0 y 20'),
  tipo_evaluacion: text('El tipo de evaluación', 100),
  ...schoolFromServer,
});

export const attendanceSchema = z.object({
  fk_student_id: id('El estudiante'),
  date: date('La fecha'),
  status: oneOf('El estado', ['presente', 'tarde', 'falta', 'justificado']),
  ...schoolFromServer,
});

// Marca del colegio: color primario #RRGGBB (se guarda en mayúsculas); null vuelve al color de EDUSIS+
export const brandingSchema = z.object({
  primary_color: z.preprocess(
    blankToNull,
    z.string({ error: 'El color debe ser un texto HEX, por ejemplo #0E5E6F' })
      .trim()
      .regex(/^#[0-9a-fA-F]{6}$/, 'El color debe tener el formato #RRGGBB, por ejemplo #0E5E6F')
      .transform((v) => v.toUpperCase())
      .nullable(),
  ),
});

// Asistencia de una sección completa (inicio del docente)
export const sectionAttendanceSchema = z.object({
  date: date('La fecha'),
  registros: z.array(z.object({
    fk_student_id: id('El estudiante'),
    status: oneOf('El estado', ['presente', 'tarde', 'falta', 'justificado']),
  }), { error: 'Faltan los registros de asistencia' })
    .min(1, 'Marca la asistencia de al menos un estudiante')
    .max(200, 'Demasiados registros'),
});

// Avisos del colegio. La sección solo se pide (y solo se acepta) cuando el destino es una sección.
export const AUDIENCIAS_AVISO = ['todos', 'apoderados', 'personal', 'seccion'];
export const announcementSchema = z.object({
  title: text('El título', 150).pipe(z.string().min(3, 'El título debe tener al menos 3 caracteres')),
  body: text('El mensaje', 5000),
  important: z.preprocess((v) => v === true || v === 'true' || v === 1 || v === '1', z.boolean()).default(false),
  audience: z.enum(AUDIENCIAS_AVISO, { error: 'Elige a quién va dirigido el aviso' }),
  fk_section_id: optId('La sección'),
}).superRefine((v, ctx) => {
  if (v.audience === 'seccion' && !v.fk_section_id) {
    ctx.addIssue({ code: 'custom', message: 'Elige la sección del aviso', path: ['fk_section_id'] });
  }
}).transform((v) => ({ ...v, fk_section_id: v.audience === 'seccion' ? v.fk_section_id : null }));

// ─── Pagos ───────────────────────────────────────────────────────────────────
// Montos: hasta 8 enteros y 2 decimales, mayores que cero. Se devuelven como texto "350.00".
const money = (label) => z.preprocess(
  toStringIfNumber,
  z.string({ error: `${label} es obligatorio` }).trim()
    .regex(/^\d{1,8}(\.\d{1,2})?$/, `${label} debe ser un monto válido, por ejemplo 350.00`)
    .refine((v) => Number(v) > 0, `${label} debe ser mayor que cero`)
    .transform((v) => Number(v).toFixed(2)),
);
const bool = (def) => z.preprocess((v) => (v === undefined ? def : v === true || v === 'true' || v === 1 || v === '1'), z.boolean());
const reason = (label = 'El motivo') => text(label, 500).pipe(z.string().min(5, `${label} debe tener al menos 5 caracteres`));
export const METODOS_PAGO = ['efectivo', 'yape', 'plin', 'transferencia'];

export const feeConceptSchema = z.object({
  name: text('El nombre', 100),
  active: bool(true),
});

export const paymentPlanSchema = z.object({
  name: text('El nombre', 150),
  fk_academic_period_id: id('El periodo'),
  fk_level_id: optId('El nivel'),
  fk_degree_id: optId('El grado'),
  active: bool(true),
  items: z.array(z.object({
    fk_concept_id: id('El concepto'),
    label: text('El nombre de la cuota', 150),
    amount: money('El monto'),
    due_date: date('La fecha de vencimiento'),
  }), { error: 'Agrega las cuotas del plan' }).min(1, 'El plan debe tener al menos una cuota').max(36, 'El plan admite como máximo 36 cuotas'),
}).refine((v) => Boolean(v.fk_level_id) !== Boolean(v.fk_degree_id), { message: 'Elige un nivel o un grado (solo uno)', path: ['fk_level_id'] });

export const discountSchema = z.object({
  name: text('El nombre', 100),
  type: z.enum(['porcentaje', 'monto'], { error: 'Elige si el descuento es un porcentaje o un monto' }),
  value: money('El valor'),
  fk_concept_id: optId('El concepto'),
  active: bool(true),
}).refine((v) => v.type !== 'porcentaje' || Number(v.value) <= 100, { message: 'El porcentaje no puede ser mayor que 100', path: ['value'] });

export const studentDiscountSchema = z.object({
  fk_discount_id: id('El descuento'),
  fk_academic_period_id: id('El periodo'),
});

export const paymentSettingsSchema = z.object({
  late_fee_enabled: bool(false),
  late_fee_type: z.enum(['fijo_unico', 'por_dia'], { error: 'Elige cómo se calcula la mora' }),
  late_fee_amount: z.preprocess((v) => (v === '' || v == null ? '0' : v), z.preprocess(toStringIfNumber, z.string().regex(/^\d{1,8}(\.\d{1,2})?$/, 'El monto de la mora no es válido'))),
  late_fee_cap: z.preprocess((v) => (v === '' || v == null ? '0' : v), z.preprocess(toStringIfNumber, z.string().regex(/^\d{1,8}(\.\d{1,2})?$/, 'El tope de la mora no es válido'))),
  grace_days: z.coerce.number({ error: 'Los días de gracia no son válidos' }).int('Los días de gracia no son válidos').min(0, 'Los días de gracia no pueden ser negativos').max(90, 'Como máximo 90 días de gracia'),
}).superRefine((v, ctx) => {
  if (!v.late_fee_enabled) return;
  if (Number(v.late_fee_amount) <= 0) ctx.addIssue({ code: 'custom', message: 'Indica el monto de la mora', path: ['late_fee_amount'] });
  if (Number(v.late_fee_cap) <= 0) ctx.addIssue({ code: 'custom', message: 'Indica el tope máximo de la mora', path: ['late_fee_cap'] });
});

const allocations = z.array(z.object({ fk_charge_id: id('La cuota'), amount: money('El monto aplicado') })).max(60).optional();

export const cashPaymentSchema = z.object({
  fk_student_id: id('El estudiante'),
  amount: money('El monto'),
  method: z.enum(METODOS_PAGO, { error: 'Elige el método de pago' }),
  operation_number: optText('El número de operación', 50),
  paid_at: optDate('La fecha de pago'),
  allocations,
}).refine((v) => v.method === 'efectivo' || Boolean(v.operation_number), { message: 'Escribe el número de operación', path: ['operation_number'] });

// Pago del apoderado: los datos van en la URL y el cuerpo es el voucher
export const parentPaymentQuerySchema = z.object({
  amount: money('El monto'),
  method: z.enum(['yape', 'plin', 'transferencia'], { error: 'Elige Yape, Plin o transferencia' }),
  operation_number: text('El número de operación', 50),
  paid_at: optDate('La fecha de pago'),
});

export const approvePaymentSchema = z.object({ allocations });
export const reasonSchema = z.object({ reason: reason() });

export const manualChargeSchema = z.object({
  fk_student_id: id('El estudiante'),
  fk_concept_id: id('El concepto'),
  label: text('La descripción', 150),
  amount: money('El monto'),
  due_date: date('La fecha de vencimiento'),
});

export const generateChargesSchema = z.object({
  fk_enrollment_id: optId('La matrícula'),
  fk_academic_period_id: optId('El periodo'),
}).refine((v) => Boolean(v.fk_enrollment_id) !== Boolean(v.fk_academic_period_id), { message: 'Indica una matrícula o un periodo', path: ['fk_enrollment_id'] });

// ─── Suscripciones de la plataforma (superadmin) ─────────────────────────────

const MODULOS_PLAN = ['pagos', 'libretas', 'siagie', 'horarios', 'comunicaciones'];
const optMoney = (label) => z.preprocess(blankToNull, money(label).nullable());
const intRange = (label, min, max) => z.coerce.number({ error: `${label} no es válido` }).int(`${label} no es válido`)
  .min(min, `${label} debe ser al menos ${min}`).max(max, `${label} puede ser como máximo ${max}`);

export const platformPlanSchema = z.object({
  name: text('El nombre', 100),
  pricing_type: z.enum(['por_alumno', 'fijo'], { error: 'Elige si el precio es por alumno o fijo' }),
  price: z.preprocess(toStringIfNumber, z.string().regex(/^\d{1,8}(\.\d{1,2})?$/, 'El precio no es válido')),
  student_limit: z.preprocess(blankToNull, intRange('El límite de alumnos', 1, 100000).nullable()),
  modules: z.array(z.enum(MODULOS_PLAN, { error: 'Hay un módulo que no existe' }), { error: 'Indica los módulos del plan' })
    .transform((m) => [...new Set(m)]),
  active: bool(true),
});

export const changePlanSchema = z.object({
  fk_plan_id: id('El plan'),
  billing_cycle: z.enum(['mensual', 'anual'], { error: 'Elige el ciclo de facturación' }),
  agreed_price: optMoney('El precio acordado').optional(),
  grace_days: intRange('Los días de gracia', 0, 60),
  starts_at: optDate('La fecha de inicio').optional(),
});

export const extendTrialSchema = z.object({ dias: intRange('Los días', 1, 90) });

export const generateInvoicesSchema = z.object({
  fecha_corte: optDate('La fecha de corte').optional(),
  fk_school_id: optId('El colegio').optional(),
});

const METODOS_PLATAFORMA = ['efectivo', 'yape', 'plin', 'transferencia', 'deposito'];

export const platformPaymentSchema = z.object({
  amount: money('El monto'),
  method: z.enum(METODOS_PLATAFORMA, { error: 'Elige el método de pago' }),
  operation_number: optText('El número de operación', 50),
  paid_at: optDate('La fecha de pago'),
}).refine((v) => v.method === 'efectivo' || Boolean(v.operation_number), { message: 'Escribe el número de operación', path: ['operation_number'] });

// Voucher que sube el colegio: los datos van en la URL y el cuerpo es el archivo
export const schoolPlatformPaymentQuerySchema = z.object({
  amount: money('El monto'),
  method: z.enum(['yape', 'plin', 'transferencia', 'deposito'], { error: 'Elige Yape, Plin, transferencia o depósito' }),
  operation_number: text('El número de operación', 50),
  paid_at: optDate('La fecha de pago'),
});

export const platformSettingsSchema = z.object({
  bank_name: optText('El banco', 100),
  bank_account: optText('El número de cuenta', 50),
  bank_cci: optText('El CCI', 50),
  account_holder: optText('El titular', 150),
  yape_number: optText('El número de Yape', 20),
  yape_name: optText('El titular de Yape', 150),
  instructions: optText('Las indicaciones', 1000),
  invoice_due_days: intRange('El plazo de pago', 0, 60),
});
