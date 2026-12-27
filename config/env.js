// Configuración de variables de entorno usadas por la autenticación.
// dotenv carga .env en process.env; se importa aquí para que este módulo
// funcione aunque se utilice de forma independiente de server.js.
import "dotenv/config";

// Clave privada para firmar y verificar los JWT (utils/token.js).
// No se define un valor por defecto a propósito: si falta en .env, fallamos
// al arrancar antes que permitir tokens firmados con un secreto inseguro.
const jwtSecret = process.env.JWT_SECRET;

// Validez del token en formato jsonwebtoken (p. ej. "24h", "7d", "30d").
// Si no se especifica, se aplica un valor razonable de 7 días.
const jwtExpiresIn = process.env.JWT_EXPIRES_IN || "7d";

if (!jwtSecret) {
  throw new Error("Missing JWT_SECRET in .env");
}

export { jwtSecret, jwtExpiresIn };
