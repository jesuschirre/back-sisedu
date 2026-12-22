// Canal "WhatsApp manual": no usa ninguna API ni librería de WhatsApp.
// Devuelve un enlace oficial https://wa.me/<teléfono>?text=<mensaje> que el administrador
// abre en su propio WhatsApp (web o móvil) y envía él mismo. Sin costo ni servicios externos.
export const buildInvitationMessage = ({ name, schoolName, url, expiresAt }) => {
  const vence = new Date(expiresAt).toLocaleString('es-PE', {
    timeZone: 'America/Lima', dateStyle: 'long', timeStyle: 'short',
  });
  const saludo = name ? `Hola ${name},` : 'Hola,';
  const colegio = schoolName ? ` de ${schoolName}` : '';
  return `${saludo} te damos acceso al sistema escolar${colegio}.\n\n`
    + `Crea tu contraseña con este enlace (es personal, no lo compartas):\n${url}\n\n`
    + `Vence el ${vence}.`;
};

export default {
  id: 'whatsapp',
  label: 'WhatsApp',
  requiresPhone: true,
  async deliver({ url, expiresAt, recipient, schoolName }) {
    const text = buildInvitationMessage({ name: recipient.name, schoolName, url, expiresAt });
    return {
      url,
      phone: recipient.phone,
      whatsapp_url: `https://wa.me/${recipient.phone}?text=${encodeURIComponent(text)}`,
    };
  },
};
