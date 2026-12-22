// Valida el body con un esquema zod antes de llegar al handler.
// Si es válido, req.body se reemplaza por los datos ya normalizados (sin espacios sobrantes,
// "" convertido en null en campos opcionales y sin campos que la ruta no usa).
// Si no, responde 400 con el primer problema encontrado.
export const validate = (schema) => (req, res, next) => {
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  req.body = parsed.data;
  return next();
};

// Para router.param('id', checkIdParam): los ids de la URL deben ser enteros positivos.
// Sin esto, /api/students/abc llegaba a la base de datos y respondía 500.
export const checkIdParam = (req, res, next, value) => {
  if (!/^[1-9]\d{0,9}$/.test(value) || Number(value) > 2147483647) {
    return res.status(400).json({ error: 'Identificador inválido' });
  }
  return next();
};
