// Middleware de autenticación basado en JWT.
// Protege rutas privadas: comprueba que la petición incluya un token válido
// antes de dejar pasar al controlador. El token es el que genera signToken
// (utils/token.js) al registrar/iniciar sesión y el cliente lo envía en la
// cabecera Authorization con el formato: "Bearer <token>".
import jwt from "jsonwebtoken";
// Clave secreta usada para verificar la firma del token (definida en .env).
import { jwtSecret } from "../config/env.js";

/* -------- Require Authentication -------- */
/**
 * Verifica el JWT de la petición y autoriza el acceso al recurso protegido.
 * Flujo: leer la cabecera Authorization -> validar formato Bearer -> extraer
 * el token -> verificar firma y expiración con jwt.verify -> adjuntar el
 * payload en req.user -> delegar al siguiente handler con next().
 * @param {import("express").Request} req - Debe incluir Authorization: Bearer <token>.
 * @param {import("express").Response} res - Respuesta HTTP con el error, si lo hay.
 * @param {import("express").NextFunction} next - Continúa hacia el controlador si el token es válido.
 * Errores: 401 (token ausente, mal formado, inválido, expirado o no vigente aún),
 * 500 (fallo inesperado durante la verificación).
 */
export const requireAuth = (req, res, next) => {
  try {
    // Leemos la cabecera estándar donde el cliente envía las credenciales.
    const header = req.headers.authorization;

    // Si no hay cabecera o no usa el esquema "Bearer ", rechazamos la petición.
    // Esto evita intentar verificar un valor ausente o con un formato incorrecto.
    if (!header || !header.startsWith("Bearer ")) {
      return res.status(401).json({
        success: false,
        message: "Authentication is required to access this resource.",
      });
    }

    // Separamos "Bearer" del token y nos quedamos con la segunda parte.
    const token = header.split(" ")[1];
    // Verifica la firma con el secreto y que el token no esté expirado.
    // Si es válido, devuelve el payload decodificado (p. ej. { id, email, name }).
    const decoded = jwt.verify(token, jwtSecret);
    // Exponemos el payload en req.user para que los controladores posteriores
    // (por ejemplo getMe) identifiquen al usuario autenticado.
    req.user = decoded;

    // Token válido: continúa con el siguiente middleware/controlador de la ruta.
    next();
  } catch (error) {
    // Firma incorrecta, token manipulado o formato JWT inválido.
    if (error.name === "JsonWebTokenError") {
      return res.status(401).json({
        success: false,
        message: "Your authentication token is invalid.",
      });
    }

    // El token era válido, pero su tiempo de vida (exp) ya pasó.
    if (error.name === "TokenExpiredError") {
      return res.status(401).json({
        success: false,
        message: "Your authentication token has expired.",
      });
    }

    // El token tiene un "not before" (nbf) en el futuro: aún no es válido.
    if (error.name === "NotBeforeError") {
      return res.status(401).json({
        success: false,
        message: "Your authentication token is not yet valid.",
      });
    }

    // Cualquier otro fallo inesperado se registra en servidor para depuración,
    // pero se devuelve un mensaje genérico al cliente (sin filtrar detalles).
    console.error(
      "Authentication Middleware Error:",
      error?.stack || error?.message || error,
    );

    return res.status(500).json({
      success: false,
      message:
        "An unexpected error occurred while verifying your authentication.",
    });
  }
};