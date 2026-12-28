// Configuración centralizada de variables de entorno del servidor.
// dotenv carga .env en process.env; se importa aquí para que este módulo
// funcione aunque se utilice de forma independiente de server.js.
import "dotenv/config";

/* -------- Auth / JWT -------- */

// Clave privada para firmar y verificar los JWT (utils/token.js / middleware/auth.js).
// No se define un valor por defecto a propósito: si falta en .env, fallamos
// al arrancar antes que permitir tokens firmados con un secreto inseguro.
const jwtSecret = process.env.JWT_SECRET;

// Validez del token en formato jsonwebtoken (p. ej. "24h", "7d", "30d").
// Si no se especifica, se aplica un valor razonable de 7 días.
const jwtExpiresIn = process.env.JWT_EXPIRES_IN || "7d";

if (!jwtSecret) {
  throw new Error("Missing JWT_SECRET in .env");
}

/* -------- ImageKit -------- */

// Clave privada de ImageKit: se usa SOLO en el servidor para operaciones
// autenticadas (subidas, etc.). Nunca debe exponerse al cliente.
const imagekitPrivateKey = process.env.IMAGEKIT_PRIVATE_KEY?.trim();
if (!imagekitPrivateKey) {
  throw new Error("IMAGEKIT_PRIVATE_KEY environment variable not set!");
}

// Clave pública de ImageKit (identifica la cuenta). Se mantiene en el server
// por coherencia de configuración; no se expone al navegador desde aquí.
const imagekitPublicKey = process.env.IMAGEKIT_PUBLIC_KEY?.trim();
if (!imagekitPublicKey) {
  throw new Error("IMAGEKIT_PUBLIC_KEY environment variable not set!");
}

// URL base del endpoint de ImageKit (p. ej. "https://ik.imagekit.io/tu_id").
// Se usa para construir URLs de medios/miniaturas en el servidor.
const imagekitUrlEndpoint = process.env.IMAGEKIT_URL_ENDPOINT?.trim();
if (!imagekitUrlEndpoint) {
  throw new Error("IMAGEKIT_URL_ENDPOINT environment variable not set!");
}

// Nombre de carpeta/proyecto dentro de ImageKit donde se organizan los uploads.
const projectName = process.env.IMAGEKIT_PROJECT_NAME?.trim() || "myphotos";

export {
  jwtSecret,
  jwtExpiresIn,
  imagekitPrivateKey,
  imagekitPublicKey,
  imagekitUrlEndpoint,
  projectName,
};
