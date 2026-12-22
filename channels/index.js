import copyLink from './copyLink.js';
import whatsappManual from './whatsappManual.js';

// Canales de envío de invitaciones. Todos cumplen la misma interfaz:
//
//   {
//     id: string,              // se guarda en auth_tokens.channel (minúsculas y "_")
//     label: string,           // nombre para mostrar
//     requiresPhone: boolean,  // si necesita el celular de la persona
//     deliver({ url, expiresAt, recipient: { name, email, phone }, schoolName })
//       → Promise<object>      // datos para el frontend (p. ej. whatsapp_url)
//   }
//
// Para agregar un canal (por ejemplo correo), crea un archivo con esa forma y añádelo aquí.
// Si el canal envía por sí mismo, deliver() hace el envío y devuelve { sent: true }.
const CHANNELS = [copyLink, whatsappManual];

export const CHANNEL_IDS = CHANNELS.map((c) => c.id);
export const DEFAULT_CHANNEL = copyLink.id;

export const getChannel = (id) => CHANNELS.find((c) => c.id === id) ?? null;
