// Controlador de autenticación: gestiona el registro de nuevos usuarios.
// Se apoya en la validación de contraseñas, el modelo de User, bcrypt para
// cifrar la contraseña y signToken para emitir el JWT de sesión.
import { validatePassword } from "../utils/passwordValidator.js";
import User from "../models/User.js";
import bcrypt from "bcrypt";
import { signToken } from "../utils/token.js";

/* -------- Register User -------- */
/**
 * Registra un usuario a partir de name, email y password.
 * Flujo: validar el cuerpo -> comprobar que el email no esté en uso ->
 * cifrar la contraseña -> crear el usuario -> devolver un JWT.
 * Errores: 400 (datos inválidos), 409 (email duplicado), 500 (fallo inesperado).
 */
export const registerUser = async (req, res) => {
  try {
    // Extraemos los campos enviados en el cuerpo (JSON) de la solicitud.
    const { name, email, password } = req.body;

    // --- 1. Validación de tipos ---
    // Antes de usar trim() o validar el contenido, nos aseguramos de que los
    // tres campos sean strings para evitar errores en tiempo de ejecución.
    if (typeof name !== "string") {
      return res.status(400).json({
        success: false,
        message: "Name must be a valid string.",
      });
    }

    if (typeof email !== "string") {
      return res.status(400).json({
        success: false,
        message: "Email must be a valid string.",
      });
    }

    if (typeof password !== "string") {
      return res.status(400).json({
        success: false,
        message: "Password must be a valid string.",
      });
    }

    // --- 2. Validación de campos obligatorios ---
    // Un string puede estar vacío o contener solo espacios en blanco.
    // No se aplica trim() a la contraseña porque los espacios pueden ser
    // intencionados y formar parte de ella.
    if (!name.trim()) {
      return res.status(400).json({
        success: false,
        message: "Name is required.",
      });
    }

    if (!email.trim()) {
      return res.status(400).json({
        success: false,
        message: "Email is required.",
      });
    }

    if (!password) {
      return res.status(400).json({
        success: false,
        message: "Password is required.",
      });
    }

    // --- 3. Validación de la fortaleza de la contraseña ---
    // validatePassword devuelve null si cumple los requisitos (mínimo 8
    // caracteres, mayúscula, minúscula, número y carácter especial) o bien
    // el mensaje de error concreto que se devuelve al cliente.
    const passwordError = validatePassword(password);

    if (passwordError) {
      return res.status(400).json({
        success: false,
        message: passwordError,
      });
    }

    // --- 4. Normalización y comprobación de unicidad del email ---
    // Pasamos el correo a minúsculas y eliminamos espacios para que
    // "User@Mail.com" y "user@mail.com" se consideren el mismo email
    // (coincide con lowercase/trim/unique en el modelo User).
    const normalizedEmail = email.toLowerCase().trim();

    // Consultamos la BD antes de crear el usuario para dar una respuesta
    // clara en lugar de depender del error de índice único de MongoDB.
    const existing = await User.findOne({ email: normalizedEmail });

    // 409 Conflict: la petición es válida, pero el recurso ya existe.
    if (existing) {
      return res.status(409).json({
        success: false,
        message: "An account with this email address already exists.",
      });
    }

    // --- 5. Cifrado de la contraseña ---
    // Nunca se almacena en texto plano: bcrypt genera una sal aleatoria y
    // aplica 10 rondas de hash (cost factor), lo que hace lento un ataque
    // por fuerza bruta.
    const hashedPassword = await bcrypt.hash(password, 10);

    // --- 6. Persistencia del usuario ---
    // Guardamos el nombre sin espacios sobrantes, el email normalizado y
    // únicamente el hash de la contraseña.
    const user = await User.create({
      name: name.trim(),
      email: normalizedEmail,
      password: hashedPassword,
    });

    // --- 7. Generación del token de sesión ---
    // signToken firma un JWT con el id, email y nombre del usuario usando
    // el secreto y la expiración definidos en config/env.js (utils/token.js).
    const token = signToken(user);

    // --- 8. Respuesta de éxito ---
    // 201 Created: se devuelve el token para autenticar peticiones futuras
    // y solo los datos públicos del usuario, nunca el hash de la contraseña.
    return res.status(201).json({
      success: true,
      message: "Your account has been created successfully.",
      token,
      user: {
        _id: user._id,
        name: user.name,
        email: user.email,
      },
    });
  } catch (error) {
    // Registramos el stack en el servidor para facilitar la depuración,
    // pero no exponemos detalles internos (BD, secretos, etc.) al cliente.
    console.error(
      "Register User Error:",
      error?.stack || error?.message || error,
    );

    return res.status(500).json({
      success: false,
      message: "An unexpected error occurred while creating your account.",
    });
  }
};
