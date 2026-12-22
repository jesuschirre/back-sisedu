// Normaliza un celular a formato internacional sin "+", como lo pide wa.me.
// Perú: 9 dígitos que empiezan en 9  →  51 + número  (p. ej. "987 654 321" → "51987654321").
// También acepta el número ya con 51, con "+51" o con "0051", y otros países si se escribe con "+".
// Devuelve null si el número no es válido.
export const normalizePhone = (input) => {
  if (input === null || input === undefined) return null;
  const raw = String(input).trim();
  if (raw === '') return null;
  if (!/^[+\d\s().-]+$/.test(raw)) return null;

  const international = raw.startsWith('+') || raw.startsWith('00');
  let digits = raw.replace(/\D/g, '');
  if (raw.startsWith('00')) digits = digits.slice(2);

  // Perú
  if (/^9\d{8}$/.test(digits) && !international) return `51${digits}`;
  if (/^519\d{8}$/.test(digits)) return digits;

  // Otro país, escrito explícitamente en formato internacional (E.164: 8 a 15 dígitos)
  if (international && !digits.startsWith('51') && /^[1-9]\d{7,14}$/.test(digits)) return digits;

  return null;
};

export const INVALID_PHONE_MESSAGE =
  'El celular no es válido. Escribe 9 dígitos que empiecen con 9 (Perú) o el número internacional con "+"';
