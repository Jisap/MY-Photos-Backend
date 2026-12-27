// Utilidad de validación de contraseñas: aplica las reglas de seguridad
// exigidas al registrar un usuario (usada por controllers/authController.js).
// Devuelve null si la contraseña es válida o un mensaje de error concreto.
/* -------- Validate Password -------- */
/**
 * Comprueba la fortaleza de una contraseña.
 * @param {*} password - Contraseña en texto plano recibida en el registro.
 * @returns {string | null} Mensaje con la primera regla incumplida, o null si cumple todas.
 */
export const validatePassword = (password) => {
  // Primero verificamos el tipo para poder usar length y las expresiones
  // regulares con seguridad (evita fallos si llega un número, null, objeto...).
  if (typeof password !== "string") {
    return "Password must be a valid string.";
  }

  // Longitud mínima de 8 caracteres para dificultar ataques por fuerza bruta.
  if (password.length < 8) {
    return "Password must be at least 8 characters long.";
  }

  // Al menos una letra mayúscula (A-Z).
  if (!/[A-Z]/.test(password)) {
    return "Password must contain at least one uppercase letter (A-Z).";
  }

  // Al menos una letra minúscula (a-z).
  if (!/[a-z]/.test(password)) {
    return "Password must contain at least one lowercase letter (a-z).";
  }

  // Al menos un carácter especial: cualquier carácter que no sea letra ni dígito.
  if (!/[^A-Za-z0-9]/.test(password)) {
    return "Password must contain at least one special character.";
  }

  // Al menos un dígito (0-9).
  if (!/[0-9]/.test(password)) {
    return "Password must contain at least one number (0-9).";
  }

  // Todas las reglas se cumplen: no hay error.
  return null;
};
