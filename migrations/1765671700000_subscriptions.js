// Suscripciones de la plataforma: lo que cada colegio le paga al dueño del SaaS.
// Son tablas de plataforma: school_id identifica al cliente, no es un filtro de tenant.
// Montos en DECIMAL(10,2). Nada se borra: facturas y pagos se anulan con motivo.
export const up = (pgm) => {
  pgm.sql(`
    CREATE TABLE plans (
      id SERIAL PRIMARY KEY,
      name VARCHAR(100) NOT NULL,
      pricing_type VARCHAR(20) NOT NULL CHECK (pricing_type IN ('por_alumno', 'fijo')),
      -- Precio mensual: por alumno con matrícula activa, o fijo por colegio. El ciclo anual factura 12 meses juntos.
      price DECIMAL(10,2) NOT NULL CHECK (price >= 0),
      student_limit INTEGER CHECK (student_limit IS NULL OR student_limit > 0),
      modules TEXT[] NOT NULL DEFAULT '{}'
        CHECK (modules <@ ARRAY['pagos', 'libretas', 'siagie', 'horarios', 'comunicaciones']::text[]),
      active BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX plans_name_unique ON plans (LOWER(name));

    CREATE TABLE subscriptions (
      id SERIAL PRIMARY KEY,
      fk_school_id INTEGER NOT NULL UNIQUE REFERENCES school(id) ON DELETE RESTRICT,
      -- Sin plan durante la prueba: tiene todos los módulos
      fk_plan_id INTEGER REFERENCES plans(id) ON DELETE RESTRICT,
      status VARCHAR(20) NOT NULL DEFAULT 'prueba'
        CHECK (status IN ('prueba', 'activa', 'vencida', 'suspendida', 'cancelada')),
      billing_cycle VARCHAR(10) NOT NULL DEFAULT 'mensual' CHECK (billing_cycle IN ('mensual', 'anual')),
      -- Precio acordado con el colegio: reemplaza al precio del plan (por alumno o fijo, según el plan)
      agreed_price DECIMAL(10,2) CHECK (agreed_price IS NULL OR agreed_price >= 0),
      trial_ends_at DATE,
      starts_at DATE,
      grace_days INTEGER NOT NULL DEFAULT 7 CHECK (grace_days BETWEEN 0 AND 60),
      status_reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE platform_invoices (
      id SERIAL PRIMARY KEY,
      number SERIAL UNIQUE,
      fk_school_id INTEGER NOT NULL REFERENCES school(id) ON DELETE RESTRICT,
      fk_subscription_id INTEGER NOT NULL REFERENCES subscriptions(id) ON DELETE RESTRICT,
      fk_plan_id INTEGER REFERENCES plans(id) ON DELETE RESTRICT,
      plan_name VARCHAR(100) NOT NULL,
      pricing_type VARCHAR(20) NOT NULL CHECK (pricing_type IN ('por_alumno', 'fijo')),
      billing_cycle VARCHAR(10) NOT NULL CHECK (billing_cycle IN ('mensual', 'anual')),
      period_start DATE NOT NULL,
      period_end DATE NOT NULL CHECK (period_end >= period_start),
      cutoff_date DATE NOT NULL,
      billable_students INTEGER NOT NULL DEFAULT 0 CHECK (billable_students >= 0),
      student_limit INTEGER,
      unit_price DECIMAL(10,2) NOT NULL,
      months INTEGER NOT NULL DEFAULT 1 CHECK (months IN (1, 12)),
      amount DECIMAL(10,2) NOT NULL CHECK (amount >= 0),
      due_date DATE NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'pendiente' CHECK (status IN ('pendiente', 'pagada', 'anulada')),
      paid_at TIMESTAMPTZ,
      void_reason TEXT,
      voided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (fk_school_id, period_start)
    );
    CREATE INDEX platform_invoices_school ON platform_invoices (fk_school_id, status, due_date);

    CREATE TABLE platform_payments (
      id SERIAL PRIMARY KEY,
      fk_school_id INTEGER NOT NULL REFERENCES school(id) ON DELETE RESTRICT,
      fk_invoice_id INTEGER NOT NULL REFERENCES platform_invoices(id) ON DELETE RESTRICT,
      amount DECIMAL(10,2) NOT NULL CHECK (amount > 0),
      method VARCHAR(20) NOT NULL CHECK (method IN ('efectivo', 'yape', 'plin', 'transferencia', 'deposito')),
      operation_number VARCHAR(50),
      paid_at DATE NOT NULL DEFAULT CURRENT_DATE,
      voucher BYTEA,
      voucher_mime VARCHAR(40),
      status VARCHAR(20) NOT NULL CHECK (status IN ('por_validar', 'aprobado', 'rechazado', 'anulado')),
      source VARCHAR(20) NOT NULL CHECK (source IN ('plataforma', 'colegio')),
      reject_reason TEXT,
      void_reason TEXT,
      registered_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      validated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      validated_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK (method = 'efectivo' OR operation_number IS NOT NULL)
    );
    CREATE UNIQUE INDEX platform_payments_operation_unique
      ON platform_payments (method, LOWER(operation_number))
      WHERE operation_number IS NOT NULL AND status NOT IN ('rechazado', 'anulado');
    CREATE INDEX platform_payments_invoice ON platform_payments (fk_invoice_id);

    -- Datos para que los colegios paguen, y el plazo de las facturas. Una sola fila.
    CREATE TABLE platform_settings (
      id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      bank_name VARCHAR(100),
      bank_account VARCHAR(50),
      bank_cci VARCHAR(50),
      account_holder VARCHAR(150),
      yape_number VARCHAR(20),
      yape_name VARCHAR(150),
      instructions TEXT,
      invoice_due_days INTEGER NOT NULL DEFAULT 10 CHECK (invoice_due_days BETWEEN 0 AND 60),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    INSERT INTO platform_settings (id) VALUES (1);

    CREATE TABLE subscription_audit_log (
      id SERIAL PRIMARY KEY,
      fk_school_id INTEGER REFERENCES school(id) ON DELETE SET NULL,
      fk_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      action VARCHAR(50) NOT NULL,
      reason TEXT,
      detail JSONB,
      ip VARCHAR(64),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX subscription_audit_school ON subscription_audit_log (fk_school_id, created_at DESC);

    -- Colegios que ya existen: prueba de 30 días desde hoy, con todos los módulos. Nadie pierde acceso.
    INSERT INTO subscriptions (fk_school_id, status, trial_ends_at)
    SELECT id, 'prueba', CURRENT_DATE + 30 FROM school;
    INSERT INTO subscription_audit_log (fk_school_id, action, detail)
    SELECT id, 'prueba_iniciada', jsonb_build_object('dias', 30, 'origen', 'migracion') FROM school;
  `);
};

export const down = (pgm) => {
  pgm.sql(`
    DROP TABLE IF EXISTS subscription_audit_log;
    DROP TABLE IF EXISTS platform_settings;
    DROP TABLE IF EXISTS platform_payments;
    DROP TABLE IF EXISTS platform_invoices;
    DROP TABLE IF EXISTS subscriptions;
    DROP TABLE IF EXISTS plans;
  `);
};
