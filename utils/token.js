// Utilidad para generar tokens JWT de autenticación.
// Tras el registro (o un futuro login), el controlador devuelve este token
// al cliente para que lo envíe en peticiones posteriores y se identifique.
import jwt from "jsonwebtoken";
// config/env.js lee JWT_SECRET y JWT_EXPIRES_IN desde .env y los exporta.
import { jwtExpiresIn, jwtSecret } from "../config/env.js";

/* -------- Generate jwt token -------- */
/**
 * Firma un JWT con los datos públicos del usuario.
 * @param {object} user - Documento de usuario devuelto por MongoDB/Mongoose.
 * @returns {string} Token JWT firmado, con una expiración configurada.
 */
export const signToken = (user) => {
  return jwt.sign(
    {
      // El payload solo incluye datos no sensibles: nunca la contraseña ni su hash.
      // Convertimos el ObjectId a string para que sea serializable en JSON.
      id: user._id.toString(),
      email: user.email,
      name: user.name,
    },
    // Clave secreta (JWT_SECRET) con la que se firma; debe mantenerse privada.
    jwtSecret,
    // Tiempo de validez del token (JWT_EXPIRES_IN, por ejemplo "7d"; por defecto "7d").
    { expiresIn: jwtExpiresIn },
  );
};
