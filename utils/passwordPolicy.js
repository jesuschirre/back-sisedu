import { z } from 'zod';

export const MIN_PASSWORD = 8;
export const MAX_PASSWORD = 128;

// Contraseñas muy comunes (filtraciones públicas y variantes en español) de 8 o más caracteres.
// Se comparan en minúsculas. No pretende ser exhaustiva: frena las primeras que prueba un atacante.
const COMMON = new Set(`
12345678 123456789 1234567890 12345678910 87654321 11111111 00000000 22222222 88888888 99999999
123123123 12341234 11223344 12121212 123456123 147258369 159753258 741852963 963852741 qwertyuiop
password password1 password12 password123 passw0rd p@ssword p@ssw0rd passwords password! iloveyou
iloveyou1 qwerty123 qwerty12 qwertyui qwerty1234 1q2w3e4r 1q2w3e4r5t 1qaz2wsx zaq12wsx q1w2e3r4
q1w2e3r4t5 asdfghjk asdfghjkl zxcvbnm1 zxcvbnm123 abcd1234 abc12345 abcdefgh 1234abcd aa123456
a1234567 a12345678 baseball football football1 superman batman123 princess sunshine sunshine1
welcome1 welcome123 trustno1 starwars computer michelle jennifer charlie1 whatever 696969696
letmein1 letmein123 dragon123 monkey123 master123 shadow123 freedom1 internet testtest test1234
admin123 admin1234 administrator administrador root1234 changeme secret123 default1 contrasena
contraseña contrasena1 contraseña1 contrasena123 contraseña123 clave123 clave1234 miclave123
micontrasena micontraseña 1234567a teamo123 teamo1234 tequiero tequiero1 tequieromucho
amorcito amorcito1 corazon1 corazon123 mariposa princesa princesa1 bonita123 hermosa1 chocolate
chocolate1 futbol123 barcelona realmadrid alianzalima universitario cristal123 peru1234 peru2024
peru2025 peru2026 lima1234 colegio1 colegio123 escuela1 escuela123 profesor profesor1 profesor123
docente1 docente123 alumno123 estudiante estudiante1 director1 director123 matricula1 sistema1
sistema123 usuario1 usuario123 bienvenido bienvenido1 holahola hola1234 hola12345 qwerty2024
qwerty2025 password2024 password2025 password2026 summer2024 verano2024 verano2025 diciembre
noviembre septiembre 01012000 01011990 12345qwert q1w2e3r4t5y6 1234qwer qwer1234 asdf1234
zaq1xsw2 aaaaaaaa abcabcabc iloveyou2 loveyou1 michael1 jordan23 pokemon1 naruto123 minecraft
`.split(/\s+/).filter(Boolean));

// Mensaje vacío si la contraseña cumple; si no, el motivo.
export const passwordProblem = (password) => {
  if (typeof password !== 'string') return 'La contraseña es obligatoria';
  if (password.length < MIN_PASSWORD) return `La contraseña debe tener al menos ${MIN_PASSWORD} caracteres`;
  if (password.length > MAX_PASSWORD) return `La contraseña debe tener como máximo ${MAX_PASSWORD} caracteres`;
  const lower = password.toLowerCase();
  if (COMMON.has(lower)) return 'Esa contraseña es demasiado común. Elige otra más difícil de adivinar';
  if (/^(.)\1+$/.test(password)) return 'La contraseña no puede ser un mismo carácter repetido';
  return '';
};

// Esquema zod para cualquier contraseña nueva (invitación, restablecimiento, Configuración, alta).
export const newPasswordSchema = z.string({ error: 'La contraseña es obligatoria' }).superRefine((value, ctx) => {
  const problem = passwordProblem(value);
  if (problem) ctx.addIssue({ code: 'custom', message: problem });
});
