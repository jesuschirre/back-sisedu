// Módulo de pagos (diagrama aprobado el 2026-12-21).
// Montos en DECIMAL(10,2). Los pagos nunca se borran: se anulan con motivo.
// "Vencido" no se guarda: se calcula al leer (pendiente o parcial con vencimiento pasado).
//
// Permisos nuevos:
//   pagos.ver / pagos.crear / pagos.editar / pagos.eliminar (anular)  — caja, validación, reportes
//   cobros.ver / cobros.crear / cobros.editar / cobros.eliminar        — conceptos, planes, descuentos
// Rol de sistema (director): todos. Roles "administrativo": pagos.ver/crear/editar y cobros.ver.

const CODES = [
  ['pagos.ver', 'Ver pagos, estados de cuenta y reportes'],
  ['pagos.crear', 'Registrar pagos en caja y generar cargos'],
  ['pagos.editar', 'Validar o rechazar pagos y configurar la mora'],
  ['pagos.eliminar', 'Anular pagos y cargos'],
  ['cobros.ver', 'Ver conceptos, planes y descuentos'],
  ['cobros.crear', 'Crear conceptos, planes y descuentos'],
  ['cobros.editar', 'Editar conceptos, planes y descuentos'],
  ['cobros.eliminar', 'Eliminar conceptos, planes y descuentos'],
];
const ADMINISTRATIVO = ['pagos.ver', 'pagos.crear', 'pagos.editar', 'cobros.ver'];
const list = (codes) => codes.map((c) => `'${c}'`).join(', ');

export const up = (pgm) => {
  pgm.sql(`
    CREATE TABLE fee_concepts (
      id SERIAL PRIMARY KEY,
      fk_school_id INTEGER NOT NULL REFERENCES school(id) ON DELETE CASCADE,
      name VARCHAR(100) NOT NULL,
      active BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX fee_concepts_school_name ON fee_concepts (fk_school_id, LOWER(name));

    CREATE TABLE payment_plans (
      id SERIAL PRIMARY KEY,
      fk_school_id INTEGER NOT NULL REFERENCES school(id) ON DELETE CASCADE,
      name VARCHAR(150) NOT NULL,
      fk_academic_period_id INTEGER NOT NULL REFERENCES academic_periods(id) ON DELETE CASCADE,
      fk_level_id INTEGER REFERENCES levels(id) ON DELETE CASCADE,
      fk_degree_id INTEGER REFERENCES degrees(id) ON DELETE CASCADE,
      active BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT payment_plans_level_or_degree CHECK ((fk_level_id IS NULL) <> (fk_degree_id IS NULL))
    );

    CREATE TABLE payment_plan_items (
      id SERIAL PRIMARY KEY,
      fk_plan_id INTEGER NOT NULL REFERENCES payment_plans(id) ON DELETE CASCADE,
      fk_concept_id INTEGER NOT NULL REFERENCES fee_concepts(id),
      label VARCHAR(150) NOT NULL,
      amount DECIMAL(10,2) NOT NULL CHECK (amount > 0),
      due_date DATE NOT NULL,
      "order" INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX payment_plan_items_plan ON payment_plan_items (fk_plan_id);

    CREATE TABLE discounts (
      id SERIAL PRIMARY KEY,
      fk_school_id INTEGER NOT NULL REFERENCES school(id) ON DELETE CASCADE,
      name VARCHAR(100) NOT NULL,
      type VARCHAR(20) NOT NULL CHECK (type IN ('porcentaje', 'monto')),
      value DECIMAL(10,2) NOT NULL CHECK (value > 0),
      fk_concept_id INTEGER REFERENCES fee_concepts(id) ON DELETE SET NULL,
      active BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT discounts_percent_max CHECK (type <> 'porcentaje' OR value <= 100)
    );

    CREATE TABLE student_discounts (
      id SERIAL PRIMARY KEY,
      fk_school_id INTEGER NOT NULL REFERENCES school(id) ON DELETE CASCADE,
      fk_student_id INTEGER NOT NULL REFERENCES student(id) ON DELETE CASCADE,
      fk_discount_id INTEGER NOT NULL REFERENCES discounts(id) ON DELETE CASCADE,
      fk_academic_period_id INTEGER NOT NULL REFERENCES academic_periods(id) ON DELETE CASCADE,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (fk_student_id, fk_discount_id, fk_academic_period_id)
    );

    CREATE TABLE charges (
      id SERIAL PRIMARY KEY,
      fk_school_id INTEGER NOT NULL REFERENCES school(id) ON DELETE CASCADE,
      fk_student_id INTEGER NOT NULL REFERENCES student(id),
      fk_enrollment_id INTEGER REFERENCES enrollment(id) ON DELETE SET NULL,
      fk_concept_id INTEGER NOT NULL REFERENCES fee_concepts(id),
      fk_plan_item_id INTEGER REFERENCES payment_plan_items(id) ON DELETE SET NULL,
      label VARCHAR(150) NOT NULL,
      amount DECIMAL(10,2) NOT NULL CHECK (amount > 0),
      discount_amount DECIMAL(10,2) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
      final_amount DECIMAL(10,2) NOT NULL CHECK (final_amount >= 0),
      late_fee DECIMAL(10,2) NOT NULL DEFAULT 0 CHECK (late_fee >= 0),
      due_date DATE NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'pendiente'
        CHECK (status IN ('pendiente', 'parcial', 'pagado', 'anulado')),
      void_reason VARCHAR(500),
      voided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      voided_at TIMESTAMPTZ,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT charges_final CHECK (final_amount = amount - discount_amount)
    );
    CREATE INDEX charges_student ON charges (fk_school_id, fk_student_id, due_date);
    -- Una cuota de un plan se genera una sola vez por matrícula
    CREATE UNIQUE INDEX charges_enrollment_item ON charges (fk_enrollment_id, fk_plan_item_id)
      WHERE fk_enrollment_id IS NOT NULL AND fk_plan_item_id IS NOT NULL;

    CREATE TABLE payments (
      id SERIAL PRIMARY KEY,
      fk_school_id INTEGER NOT NULL REFERENCES school(id) ON DELETE CASCADE,
      fk_student_id INTEGER NOT NULL REFERENCES student(id),
      amount DECIMAL(10,2) NOT NULL CHECK (amount > 0),
      method VARCHAR(20) NOT NULL CHECK (method IN ('efectivo', 'yape', 'plin', 'transferencia')),
      operation_number VARCHAR(50),
      paid_at DATE NOT NULL DEFAULT CURRENT_DATE,
      voucher BYTEA,
      voucher_mime VARCHAR(50),
      status VARCHAR(20) NOT NULL CHECK (status IN ('por_validar', 'aprobado', 'rechazado', 'anulado')),
      source VARCHAR(20) NOT NULL CHECK (source IN ('caja', 'apoderado')),
      reject_reason VARCHAR(500),
      void_reason VARCHAR(500),
      registered_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      validated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      validated_at TIMESTAMPTZ,
      voided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      voided_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT payments_operation_required CHECK (method = 'efectivo' OR operation_number IS NOT NULL)
    );
    CREATE INDEX payments_school_status ON payments (fk_school_id, status, created_at DESC);
    CREATE INDEX payments_student ON payments (fk_school_id, fk_student_id);
    -- El mismo número de operación no puede usarse dos veces (los rechazados no cuentan)
    CREATE UNIQUE INDEX payments_operation_unique ON payments (fk_school_id, method, LOWER(operation_number))
      WHERE operation_number IS NOT NULL AND status <> 'rechazado';

    CREATE TABLE payment_allocations (
      id SERIAL PRIMARY KEY,
      fk_payment_id INTEGER NOT NULL REFERENCES payments(id),
      fk_charge_id INTEGER NOT NULL REFERENCES charges(id),
      amount DECIMAL(10,2) NOT NULL CHECK (amount > 0),
      UNIQUE (fk_payment_id, fk_charge_id)
    );
    CREATE INDEX payment_allocations_charge ON payment_allocations (fk_charge_id);

    CREATE TABLE receipts (
      id SERIAL PRIMARY KEY,
      fk_school_id INTEGER NOT NULL REFERENCES school(id) ON DELETE CASCADE,
      fk_payment_id INTEGER NOT NULL UNIQUE REFERENCES payments(id),
      number INTEGER NOT NULL,
      issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (fk_school_id, number)
    );

    CREATE TABLE school_payment_settings (
      fk_school_id INTEGER PRIMARY KEY REFERENCES school(id) ON DELETE CASCADE,
      late_fee_enabled BOOLEAN NOT NULL DEFAULT false,
      late_fee_type VARCHAR(20) NOT NULL DEFAULT 'fijo_unico' CHECK (late_fee_type IN ('fijo_unico', 'por_dia')),
      late_fee_amount DECIMAL(10,2) NOT NULL DEFAULT 0 CHECK (late_fee_amount >= 0),
      late_fee_cap DECIMAL(10,2) NOT NULL DEFAULT 0 CHECK (late_fee_cap >= 0),
      grace_days INTEGER NOT NULL DEFAULT 0 CHECK (grace_days >= 0),
      last_receipt_number INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE payment_audit_log (
      id SERIAL PRIMARY KEY,
      fk_school_id INTEGER NOT NULL REFERENCES school(id) ON DELETE CASCADE,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      action VARCHAR(40) NOT NULL,
      fk_payment_id INTEGER REFERENCES payments(id),
      fk_charge_id INTEGER REFERENCES charges(id),
      reason VARCHAR(500),
      detail JSONB,
      ip VARCHAR(64),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX payment_audit_school ON payment_audit_log (fk_school_id, created_at DESC);
  `);

  pgm.sql(`
    INSERT INTO permission (codigo, name) VALUES
    ${CODES.map(([c, n]) => `('${c}', '${n}')`).join(', ')}
    ON CONFLICT (codigo) DO NOTHING
  `);
  const grant = (where, codes) => pgm.sql(`
    INSERT INTO rol_permission (fk_rol_id, fk_permission_id, fk_school_id)
    SELECT r.id, p.id, r.fk_school_id
      FROM rol r CROSS JOIN permission p
     WHERE (${where}) AND p.codigo IN (${list(codes)})
    ON CONFLICT DO NOTHING
  `);
  grant('r.is_system', CODES.map(([c]) => c));
  grant(`LOWER(r.name) = 'administrativo'`, ADMINISTRATIVO);
};

export const down = (pgm) => {
  pgm.sql(`
    DROP TABLE payment_audit_log, school_payment_settings, receipts, payment_allocations, payments,
      charges, student_discounts, discounts, payment_plan_items, payment_plans, fee_concepts;
  `);
  pgm.sql(`DELETE FROM permission WHERE codigo IN (${list(CODES.map(([c]) => c))})`);
};
