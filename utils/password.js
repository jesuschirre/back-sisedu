import bcrypt from 'bcrypt';

export const BCRYPT_COST = 12;

// Hash de una contraseña inexistente: se compara contra él cuando el usuario no existe,
// para que la respuesta tarde lo mismo y no se pueda saber qué correos están registrados.
const DUMMY_HASH = bcrypt.hashSync('dummy-password-para-igualar-tiempos', BCRYPT_COST);

export const hashPassword = (password) => bcrypt.hash(password, BCRYPT_COST);

export const verifyPassword = async (password, hash) => {
  if (!hash) {
    await bcrypt.compare(password, DUMMY_HASH);
    return false;
  }
  return bcrypt.compare(password, hash);
};

// true si el hash se creó con un costo menor al actual (p. ej. los antiguos de cost 10)
export const needsRehash = (hash) => {
  try {
    return bcrypt.getRounds(hash) < BCRYPT_COST;
  } catch {
    return false;
  }
};
