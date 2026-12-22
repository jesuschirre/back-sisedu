import { env } from './config/env.js';
import app from './app.js';

// Las tablas se crean con migraciones (npm run migrate), no al arrancar
app.listen(env.PORT, () => {
  console.log(`Servidor Express corriendo en el puerto ${env.PORT}`);
});
