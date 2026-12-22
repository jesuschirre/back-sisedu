// Migración base: refleja el esquema que creaban los archivos de /models.
// Usa IF NOT EXISTS, así que en la base de datos actual no cambia nada
// y en una base nueva (tests, otro entorno) crea todas las tablas.

export const up = (pgm) => {
  pgm.sql(`
    CREATE TABLE IF NOT EXISTS school (
      id SERIAL PRIMARY KEY,
      name VARCHAR(150) NOT NULL,
      slug VARCHAR(150) UNIQUE,
      contact_email VARCHAR(150),
      status VARCHAR(20) CHECK (status IN ('activo', 'inactivo')) DEFAULT 'activo'
    );

    CREATE TABLE IF NOT EXISTS people (
      id SERIAL PRIMARY KEY,
      name VARCHAR(150) NOT NULL,
      dni VARCHAR(8) NOT NULL UNIQUE,
      address VARCHAR(150),
      email VARCHAR(150) UNIQUE,
      fk_school_id INTEGER REFERENCES school(id)
    );

    CREATE TABLE IF NOT EXISTS rol (
      id SERIAL PRIMARY KEY,
      name VARCHAR(150) UNIQUE NOT NULL,
      description VARCHAR(255),
      fk_school_id INTEGER REFERENCES school(id)
    );

    CREATE TABLE IF NOT EXISTS permission (
      id SERIAL PRIMARY KEY,
      name VARCHAR(150) NOT NULL,
      description VARCHAR(255),
      codigo VARCHAR(50) UNIQUE NOT NULL
    );

    CREATE TABLE IF NOT EXISTS module (
      id SERIAL PRIMARY KEY,
      name VARCHAR(150) UNIQUE NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      username VARCHAR(150) UNIQUE NOT NULL,
      password_hash VARCHAR(255) NOT NULL,
      state VARCHAR(20) CHECK (state IN ('activo', 'inactivo', 'bloqueado')) DEFAULT 'activo',
      last_access TIMESTAMP,
      fk_people_id INTEGER REFERENCES people(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS student (
      id SERIAL PRIMARY KEY,
      start_date DATE DEFAULT CURRENT_DATE,
      state VARCHAR(20) CHECK (state IN ('activo', 'inactivo', 'retirado', 'graduado')) DEFAULT 'activo',
      fk_people_id INTEGER REFERENCES people(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS teacher (
      id SERIAL PRIMARY KEY,
      hiring_date DATE DEFAULT CURRENT_DATE,
      specialty VARCHAR(150),
      state VARCHAR(20) CHECK (state IN ('activo', 'inactivo', 'jubilado')) DEFAULT 'activo',
      fk_people_id INTEGER REFERENCES people(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS parent (
      id SERIAL PRIMARY KEY,
      occupation VARCHAR(150),
      fk_people_id INTEGER REFERENCES people(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS staff (
      id SERIAL PRIMARY KEY,
      fk_people_id INTEGER REFERENCES people(id) ON DELETE CASCADE,
      position VARCHAR(150) NOT NULL
    );

    CREATE TABLE IF NOT EXISTS student_parent (
      fk_parent_id INTEGER REFERENCES parent(id) ON DELETE CASCADE,
      fk_student_id INTEGER REFERENCES student(id) ON DELETE CASCADE,
      PRIMARY KEY (fk_parent_id, fk_student_id)
    );

    CREATE TABLE IF NOT EXISTS user_rol (
      fk_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      fk_rol_id INTEGER REFERENCES rol(id) ON DELETE CASCADE,
      fk_school_id INTEGER REFERENCES school(id),
      PRIMARY KEY (fk_user_id, fk_rol_id)
    );

    CREATE TABLE IF NOT EXISTS rol_permission (
      fk_rol_id INTEGER REFERENCES rol(id) ON DELETE CASCADE,
      fk_permission_id INTEGER REFERENCES permission(id) ON DELETE CASCADE,
      fk_school_id INTEGER REFERENCES school(id),
      PRIMARY KEY (fk_rol_id, fk_permission_id)
    );

    CREATE TABLE IF NOT EXISTS extra_user_permission (
      fk_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      fk_permission_id INTEGER REFERENCES permission(id) ON DELETE CASCADE,
      tipo VARCHAR(10) CHECK (tipo IN ('conceder', 'denegar')) NOT NULL,
      PRIMARY KEY (fk_user_id, fk_permission_id),
      fk_school_id INTEGER REFERENCES school(id)
    );

    CREATE TABLE IF NOT EXISTS levels (
      id SERIAL PRIMARY KEY,
      name VARCHAR(150) NOT NULL,
      fk_school_id INTEGER REFERENCES school(id)
    );

    CREATE TABLE IF NOT EXISTS degrees (
      id SERIAL PRIMARY KEY,
      name VARCHAR(150) NOT NULL,
      fk_levels INTEGER REFERENCES levels(id),
      fk_school_id INTEGER REFERENCES school(id)
    );

    CREATE TABLE IF NOT EXISTS academic_periods (
      id SERIAL PRIMARY KEY,
      name VARCHAR(150) NOT NULL,
      start_date DATE,
      end_date DATE,
      status VARCHAR(50),
      year INTEGER,
      fk_school_id INTEGER REFERENCES school(id)
    );

    CREATE TABLE IF NOT EXISTS courses (
      id SERIAL PRIMARY KEY,
      name VARCHAR(150) NOT NULL,
      description VARCHAR(255),
      fk_school_id INTEGER REFERENCES school(id)
    );

    CREATE TABLE IF NOT EXISTS sections (
      id SERIAL PRIMARY KEY,
      name VARCHAR(150) NOT NULL,
      fk_degrees INTEGER REFERENCES degrees(id),
      fk_academic_period_id INTEGER REFERENCES academic_periods(id),
      capacity INTEGER,
      fk_tutor_id INTEGER REFERENCES teacher(id),
      fk_school_id INTEGER REFERENCES school(id)
    );

    CREATE TABLE IF NOT EXISTS teacher_subjects (
      id SERIAL PRIMARY KEY,
      teacher_id INTEGER REFERENCES teacher(id),
      course_id INTEGER REFERENCES courses(id),
      section_id INTEGER REFERENCES sections(id),
      fk_school_id INTEGER REFERENCES school(id)
    );

    CREATE TABLE IF NOT EXISTS enrollment (
      id SERIAL PRIMARY KEY,
      date DATE,
      status VARCHAR(50),
      fk_school_id INTEGER REFERENCES school(id),
      fk_student_id INTEGER REFERENCES student(id),
      fk_academic_periods INTEGER REFERENCES academic_periods(id)
    );

    CREATE TABLE IF NOT EXISTS periodos_evaluacion (
      id SERIAL PRIMARY KEY,
      tipo VARCHAR(20) NOT NULL CHECK (tipo IN ('bimestre', 'trimestre')),
      start_date DATE NOT NULL,
      end_date DATE NOT NULL,
      fk_academic_period_id INTEGER NOT NULL REFERENCES academic_periods(id),
      fk_school_id INTEGER REFERENCES school(id)
    );

    CREATE TABLE IF NOT EXISTS calificaciones (
      id SERIAL PRIMARY KEY,
      fk_student_id INTEGER NOT NULL REFERENCES student(id),
      fk_course_id INTEGER NOT NULL REFERENCES courses(id),
      fk_periodo_evaluacion INTEGER NULL REFERENCES periodos_evaluacion(id),
      nota NUMERIC(5, 2) NOT NULL,
      tipo_evaluacion VARCHAR(100) NOT NULL,
      fk_school_id INTEGER REFERENCES school(id),
      fk_academic_periods INTEGER REFERENCES academic_periods(id)
    );

    CREATE TABLE IF NOT EXISTS asistencias (
      id SERIAL PRIMARY KEY,
      fk_student_id INTEGER NOT NULL REFERENCES student(id),
      date DATE NOT NULL,
      status VARCHAR(20) NOT NULL CHECK (status IN ('presente', 'tarde', 'falta', 'justificado')),
      fk_school_id INTEGER REFERENCES school(id)
    );
  `);
};

// La base no se revierte: borraría todos los datos.
export const down = false;
