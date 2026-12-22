// Filtro opcional por año académico en las listas (?period=<id>).
// Devuelve el id (o null si no se pidió). Si el valor no es un id válido, responde 400 y devuelve undefined.
export const periodFromQuery = (req, res) => {
  const raw = req.query.period;
  if (raw === undefined || raw === '' || raw === 'todos') return null;
  if (!/^[1-9]\d{0,9}$/.test(String(raw)) || Number(raw) > 2147483647) {
    res.status(400).json({ error: 'El año académico no es válido' });
    return undefined;
  }
  return Number(raw);
};
