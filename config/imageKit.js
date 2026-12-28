// Cliente de ImageKit para el servidor.
// Se usa en los controladores para subir/gestionar archivos en ImageKit.
// La clave privada se lee desde la configuración de entorno (nunca exponerla al cliente).
import ImageKit, { toFile } from "@imagekit/nodejs";
import { imagekitPrivateKey } from "./env.js";

// Instancia autenticada del SDK; timeout amplio para permitir subidas de archivos grandes.
export const imagekit = new ImageKit({
  privateKey: imagekitPrivateKey,
  timeout: 5 * 60 * 1000,
});

// Reexportamos toFile para convertir buffers (p. ej. de multer) al formato que espera el SDK.
export { toFile };