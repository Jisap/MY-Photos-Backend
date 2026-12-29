// Controlador de autenticación: registro, inicio de sesión y consulta del
// perfil del usuario autenticado.
// Se apoya en la validación de contraseñas, el modelo de User, bcrypt para
// cifrar/comparar contraseñas y signToken para emitir el JWT de sesión.
import { validatePassword } from "../utils/passwordValidator.js";
import User from "../models/User.js";
import bcrypt from "bcryptjs";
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

/* -------- Login User -------- */
/**
 * Autentica a un usuario existente con email y contraseña.
 * Flujo: validar el cuerpo -> normalizar el email -> buscar el usuario
 * incluyendo el hash -> comparar con bcrypt -> devolver un JWT.
 * Errores: 400 (datos inválidos), 401 (email no registrado, cuenta sin
 * contraseña o contraseña incorrecta), 500 (fallo inesperado).
 * Nota: los mensajes de 401 son específicos, por lo que distinguen si el
 * email existe; un enfoque más seguro sería usar un mensaje genérico.
 */
export const loginUser = async (req, res) => {
  try {
    // Extraemos las credenciales del cuerpo (JSON) de la solicitud.
    const { email, password } = req.body;

    // --- 1. Validación de tipos ---
    // Evitamos aplicar métodos de string o pasar valores inválidos a la BD.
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
    // No se hace trim() de la contraseña: los espacios pueden ser parte válida
    // de la contraseña elegida al registrarse.
    if (!email) {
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

    // --- 3. Normalización del email ---
    // Igual que en registerUser: minúsculas y sin espacios para que la
    // búsqueda coincida con el email almacenado de forma normalizada.
    const normalizedEmail = email.toLowerCase().trim();

    // --- 4. Búsqueda del usuario incluyendo el hash de la contraseña ---
    // El esquema de User define password con select: false para no devolverlo
    // por defecto; "+password" lo incluye expresamente solo en esta consulta,
    // ya que bcrypt.compare lo necesita para verificar la contraseña.
    const user = await User.findOne({ email: normalizedEmail }).select(
      "+password",
    );

    // 401 Unauthorized: no existe ninguna cuenta con ese email.
    if (!user) {
      return res.status(401).json({
        success: false,
        message: "No account was found with the provided email address.",
      });
    }

    // Protección para cuentas sin autenticación por contraseña (por ejemplo,
    // creadas mediante otro proveedor): evita comparar contra un valor vacío.
    if (!user.password) {
      return res.status(401).json({
        success: false,
        message: "Password authentication is not available for this account.",
      });
    }

    // --- 5. Verificación de la contraseña ---
    // bcrypt.compare cifra la contraseña recibida usando la sal guardada en el
    // hash y compara ambos hashes; devuelve true solo si coinciden.
    const isMatch = await bcrypt.compare(password, user.password);

    // 401 Unauthorized: la contraseña no coincide con la del usuario.
    if (!isMatch) {
      return res.status(401).json({
        success: false,
        message: "The password you entered is incorrect.",
      });
    }

    // --- 6. Generación del token de sesión ---
    // Mismo JWT que en el registro (id, email y name), firmado con JWT_SECRET.
    const token = signToken(user);

    // --- 7. Respuesta de éxito ---
    // 200 OK: devolvemos el token y solo los datos públicos del usuario,
    // excluyendo siempre el hash de la contraseña.
    return res.status(200).json({
      success: true,
      message: "You have logged in successfully.",
      token,
      user: {
        _id: user._id,
        name: user.name,
        email: user.email,
      },
    });
  } catch (error) {
    // Logueamos el error en el servidor para depurar, sin exponer detalles
    // internos (BD, secretos, etc.) en la respuesta al cliente.
    console.error("Login User Error:", error?.stack || error?.message || error);

    return res.status(500).json({
      success: false,
      message: "An unexpected error occurred while logging in.",
    });
  }
};

/* -------- Get Current User -------- */
/**
 * Devuelve los datos del usuario autenticado ("perfil actual").
 * Requiere un middleware previo que verifique el JWT de la cabecera y
 * coloque el payload decodificado en req.user (con el campo `id` que genera
 * signToken en utils/token.js).
 * Errores: 404 (la cuenta ya no existe), 500 (fallo inesperado).
 */
export const getMe = async (req, res) => {
  try {
    // Buscamos en la BD el documento completo a partir del id del token,
    // en lugar de fiarnos únicamente de los datos del payload del JWT: así
    // se devuelve el estado actual del perfil.
    // El "?." evita lanzar un TypeError si req.user no está definido.
    const user = await User.findById(req.user?.id);

    // 404 Not Found: el token era válido, pero la cuenta fue eliminada
    // después de emitirlo (o el id no corresponde a ningún usuario).
    if (!user) {
      return res.status(404).json({
        success: false,
        message: "The requested user account could not be found.",
      });
    }

    // 200 OK: se devuelve el documento de usuario completo. Es seguro
    // hacerlo directamente porque password tiene select: false en el modelo
    // User, por lo que el hash nunca se incluye en la consulta.
    return res.status(200).json({
      success: true,
      message: "Your profile has been retrieved successfully.",
      user,
    });
  } catch (error) {
    // Registramos el stack en el servidor y devolvemos un mensaje genérico
    // para no exponer detalles internos al cliente.
    console.error(
      "Get Current User Error:",
      error?.stack || error?.message || error,
    );

    return res.status(500).json({
      success: false,
      message: "An unexpected error occurred while retrieving your profile.",
    });
  }
};
