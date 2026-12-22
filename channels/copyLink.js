// Canal "copiar enlace": el servidor solo entrega el enlace y el administrador lo copia
// y lo comparte por el medio que prefiera.
export default {
  id: 'copy_link',
  label: 'Copiar enlace',
  requiresPhone: false,
  async deliver({ url }) {
    return { url };
  },
};
