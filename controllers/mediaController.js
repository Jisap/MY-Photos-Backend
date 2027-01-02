import { imagekit, toFile } from "../config/imageKit.js";
import { imagekitUrlEndpoint, projectName } from "../config/env.js";
import Media from "../models/Media.js";
import Album from "../models/Album.js";
import mongoose from "mongoose";

/* -------- Upload Media -------- */
/**
 * Sube uno o varios archivos a ImageKit y registra sus metadatos en MongoDB.
 * Ruta: POST /api/media/upload (mediaRoutes.js), montada en server.js bajo `/api/media`.
 * Middlewares previos (se ejecutan ANTES de entrar en este controlador y de su try/catch):
 * - `requireAuth`: valida JWT y expone `req.user.id`. Si falla, responde 401 (o 500)
 *   con `{ success: false, message }`.
 * - `upload.array("media", 20)` (Multer, memoria): exige campo `"media"`, admite hasta
 *   20 archivos de máx. 1 GB cada uno y solo MIME `image/*` o `video/*`. Expone `req.files`
 *   (array, `[]` si no llegó ninguno) con los buffers en `file.buffer`.
 *   Si Multer falla, el error salta al manejador global de `server.js`, que responde
 *   `{ message: ... }` SIN `success: false`:
 *     · MIME no permitido: error con `status: 400` -> 400 ("Only image and video files are allowed.").
 *     · `MulterError` (archivo > 1 GB, más de 20 archivos o campo distinto de `"media"`):
 *       `MulterError` no tiene `.status`, así que `error.status || 500` devuelve 500
 *       con el mensaje de Multer (p. ej. "File too large").
 *
 * Flujo dentro del controlador:
 * 1) Valida `files` (`!files` o `files.length === 0` -> 400 con `success: false`).
 * 2) Procesa los archivos SECUENCIALMENTE (`for...of` con `await`, no en paralelo):
 *    sube a ImageKit en `/${projectName}/Videos` o `/${projectName}/Photos` (prefijo
 *    `Date.now()` en `fileName` y `useUniqueFileName: true`), construye `thumbnailUrl`
 *    sobre `imagekitUrlEndpoint` con `tr:w-400` (para vídeo con sufijo `/ik-thumbnail.jpg`),
 *    extrae etiquetas y guarda cada documento con `Media.create`.
 * 3) Devuelve 201 `{ success: true, message: "Successfully uploaded item." (1) o
 *    "Successfully uploaded N items." (varios), media: uploadedMedia }`.
 *
 * Importante (no atómico): si el archivo k-ésimo falla en ImageKit o MongoDB, el `catch`
 * devuelve 500 `{ success: false, message: "An unexpected error occurred while uploading your media." }`,
 * pero los archivos 0..k-1 ya subidos a ImageKit y guardados en MongoDB NO se revierten.
 * Errores propios del controlador: 400 (sin archivos), 500 (fallo en ImageKit/MongoDB).
 */
export const uploadMedia = async (req, res) => {
  try {
    // `req.files` lo proporciona multer (`upload.array("media", 20)`): array de archivos en memoria.
    const files = req.files;

    // Comprueba que la colección exista (con `upload.array` siempre es un array, pero se protege).
    if (!files) {
      return res.status(400).json({
        success: false,
        message: "No files were provided.",
      });
    }

    // Comprueba que no esté vacía: si no llegó ningún archivo en el campo `"media"`, `files` es `[]`.
    if (files.length === 0) {
      return res.status(400).json({
        success: false,
        message: "The uploaded files list is empty.",
      });
    }

    const uploadedMedia = [];

    for (const file of files) {
      // Determina el tipo de medio según el mimetype reportado por multer.
      const isVideo = file.mimetype.startsWith("video/");
      const mediaType = isVideo ? "video" : "image";
      // Convierte el buffer en memoria al formato que espera el SDK de ImageKit.
      const fileObj = await toFile(file.buffer, file.originalname, {
        type: file.mimetype,
      });

      // Parámetros de subida: carpeta por tipo (/${projectName}/Photos o /Videos), `fileName` con
      // prefijo de timestamp y `useUniqueFileName: true` (ImageKit garantiza nombre único).
      const uploadParams = {
        file: fileObj,
        fileName: `${Date.now()}-${file.originalname}`,
        folder: isVideo ? `/${projectName}/Videos` : `/${projectName}/Photos`,
        useUniqueFileName: true,
        responseFields: ["tags"],
      };

      // Sube el archivo a ImageKit y obtiene la respuesta con URL/fileId/metadatos.
      const ikRes = await imagekit.files.upload(uploadParams);

      // Construye la URL del thumbnail sobre `imagekitUrlEndpoint` con `tr:w-400` (ancho 400 px).
      // Para vídeo apunta al recurso derivado `ik-thumbnail.jpg` (miniatura de ImageKit para vídeo).
      const title = file.originalname;
      const endpoint = imagekitUrlEndpoint;
      const imagePath = ikRes.filePath.replace(/^\/+/, "");
      const transformation = "tr:w-400";
      const thumbnailUrl = isVideo
        ? `${endpoint}/${transformation}/${imagePath}/ik-thumbnail.jpg`
        : `${endpoint}/${transformation}/${imagePath}`;

      // Extrae etiquetas para `objects` (en minúsculas y sin espacios extremos, sin deduplicar).
      // Ojo: la guarda exige `ikRes.AllTags` truthy ADEMÁS de `Array.isArray(ikRes.AITags)`
      // (aunque luego recorre `AITags`), y en `uploadParams` solo se pidió `responseFields: ["tags"]`.
      const detectedObjects = [];

      if (ikRes.AllTags && Array.isArray(ikRes.AITags)) {
        ikRes.AITags.forEach((tag) => {
          if (tag.name && typeof tag.name === "string") {
            detectedObjects.push(tag.name.toLowerCase().trim());
          }
        });
      }

      // Persiste el documento Media con metadatos del archivo y referencia al dueño.
      const item = await Media.create({
        title: title || (isVideo ? "Untitled Video" : "Untitled Photo"),
        url: ikRes.url,
        thumbnailUrl,
        fileId: ikRes.fileId,
        size: ikRes.size || file.size,
        format: ikRes.fileType || (isVideo ? "mp4" : "jpg"),
        mediaType,
        duration: ikRes.duration || 0,
        width: ikRes.width || 1200,
        height: ikRes.height || 800,
        owner: req.user?.id,
        objects: detectedObjects,
      });

      uploadedMedia.push(item);
    }

    // 201 Created: devuelve los medios creados (uno o varios).
    return res.status(201).json({
      success: true,
      message:
        uploadedMedia.length === 1
          ? "Successfully uploaded item."
          : `Successfully uploaded ${uploadedMedia.length} items.`,
      media: uploadedMedia,
    });
  } catch (error) {
    // Log en servidor para depuración; respuesta genérica al cliente.
    console.error(
      "Upload Media Error:",
      error?.stack || error?.message || error,
    );

    return res.status(500).json({
      success: false,
      message: "An unexpected error occurred while uploading your media.",
    });
  }
};

/* -------- Get Media -------- */
/**
 * Lista los medios del usuario autenticado que NO están en papelera (`isTrash: false`).
 * Ruta: GET /api/media. Requiere `requireAuth` previo (`req.user.id`); si el token falta
 * o no es válido, `requireAuth` responde 401 (o 500) con `{ success: false, message }`.
 *
 * Filtros opcionales por query (`req.query`):
 * - `favorite`: solo filtra si es exactamente el string `"true"` (`isFavorite = true`).
 *   Otros valores (`"false"`, ausente, etc.) NO excluyen favoritos: simplemente no filtran.
 * - `type`: solo filtra si vale `"image"` o `"video"` (`mediaType`). Otros valores
 *   (`"all"`, etc.) se ignoran.
 * - `q`: búsqueda de texto LITERAL e insensible a mayúsculas (`$regex` con `$options: "i"`)
 *   mediante `$or` sobre `title` y `objects` (etiquetas detectadas). Solo se aplica si `q`
 *   es string y `q.trim()` no está vacío; usa `q.trim()` y ESCAPA previamente los
 *   metacaracteres de regex para que no actúen como sintaxis regex ni provoquen un 500.
 *
 * Devuelve 200 `{ success: true, message: "Media retrieved successfully." (o "No media found."
 * si no hay resultados), counts: { totalMedia, totalImages, totalVideos }, media }`:
 * - `media` va ordenada por `createdAt` descendente y SIN paginación (trae todos los
 *   documentos que cumplen el filtro).
 * - `counts` se calcula con `reduce` en memoria sobre esa lista ya filtrada (refleja los
 *   filtros de búsqueda/tipo/favorito activos, no siempre los totales de la biblioteca).
 * Errores: 401/500 de `requireAuth` (antes del controlador) y 500 del `catch`
 * `{ success: false, message: "An unexpected error occurred while retrieving your media." }`.
 */
export const getMedia = async (req, res) => {
  try {
    // Desestructuración de query: favorite, q (búsqueda) y type ("image" | "video").
    const { favorite, q, type } = req.query;

    // Filtro base: solo medios del dueño (`req.user.id`) y que no estén en papelera (`isTrash: false`).
    const filter = { owner: req.user?.id, isTrash: false };

    // Filtro opcional: solo favoritos (exige string exacto "true"; "false" u otros no filtran).
    if (favorite === "true") {
      filter.isFavorite = true;
    }

    // Filtro opcional: por tipo de medio (solo "video" o "image"; otros valores como "all" se ignoran).
    if (type === "video" || type === "image") {
      filter.mediaType = type;
    }

    // Búsqueda opcional por texto: título u objetos detectados, case-insensitive (`$options: "i"`).
    // Solo aplica si `q` es string y tiene contenido tras recortar espacios extremos.
    if (q && typeof q === "string" && q.trim()) {
      // Escapa metacaracteres de regex (`.*+?^${}()|[]\`) para que búsquedas literales como
      // "a+b", "c++" o "(1)" se traten como texto plano (substring) y no provoquen un
      // error de patrón de expresión regular en MongoDB que acabaría en un 500.
      const searchTerm = q.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

      // $or: basta con que el término coincida en `title` O en el array `objects`.
      filter.$or = [
        { title: { $regex: searchTerm, $options: "i" } },   // Coincidencia parcial en el título.
        { objects: { $regex: searchTerm, $options: "i" } }, // Coincidencia parcial en alguna etiqueta de `objects`.
      ];
    }

    // Consulta ordenada por más reciente primero.
    const media = await Media.find(filter).sort({ createdAt: -1 });

    // Contadores calculados sobre el conjunto ya filtrado.
    const counts = media.reduce(                                // reduce(): método que aplica una función reductora a cada elemento del array, devolviendo un único valor.
      (result, item) => {                                       // result: acumulador, item: elemento actual del array.
        result.totalMedia++;

        if (item.mediaType === "image") {                       // Si el tipo de medio es image, se incrementa el contador de imágenes.
          result.totalImages++;
        } else if (item.mediaType === "video") {                // Si el tipo de medio es video, se incrementa el contador de videos.
          result.totalVideos++;
        }

        return result;                                          // Devuelve el acumulador para la siguiente iteración.
      },
      {
        totalMedia: 0,                                          // Inicializa el contador total de medios.
        totalImages: 0,                                         // Inicializa el contador de imágenes.
        totalVideos: 0,                                         // Inicializa el contador de videos.
      },
    );

    return res.status(200).json({
      success: true,
      message:
        media.length === 0
          ? "No media found."
          : "Media retrieved successfully.",
      counts,
      media,
    });
  } catch (error) {
    // Log en servidor para depuración; respuesta genérica al cliente.
    console.error("Get Media Error:", error?.stack || error?.message || error);

    return res.status(500).json({
      success: false,
      message: "An unexpected error occurred while retrieving your media.",
    });
  }
};

/* -------- Toggle Favorite -------- */
/**
 * Alterna el estado de favorito de un medio del usuario autenticado (invierte `isFavorite`;
 * NO acepta un valor fijo en body: para fijar/quitar de forma idempotente el cliente comprueba antes `isFavorite`).
 * Ruta: PATCH /api/media/:id/favorite. Requiere `requireAuth` previo (`req.user.id`); errores de auth
 * (401, o 500 inesperado) los responde `requireAuth` antes de llegar al controlador.
 * Flujo: validar ObjectId -> buscar por `_id` y `owner` (NO filtra por `isTrash`, así que también
 * permite alternar favoritos de medios que están en papelera) -> invertir `isFavorite` -> `save()`.
 * Éxito: 200 `{ success: true, message: "Media added to favorites successfully." o
 * "Media removed from favorites successfully.", media: <documento Media actualizado> }`.
 * Errores propios: 400 (ID inválido), 404 (medio no encontrado/no pertenece al usuario), 500 (fallo inesperado).
 */
export const toggleFavorite = async (req, res) => {
  try {
    // ID del medio recibido por parámetro de ruta.
    const { id } = req.params;

    // Valida que el ID tenga formato de ObjectId válido de MongoDB.
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "The provided media ID is invalid.",
      });
    }

    // Busca el medio por ID asegurando que pertenezca al usuario autenticado.
    const item = await Media.findOne({ _id: id, owner: req.user?.id });

    // Si no existe o no pertenece al usuario, responde 404.
    if (!item) {
      return res.status(404).json({
        success: false,
        message: "The requested media could not be found.",
      });
    }

    // Invierte el estado de favorito y persiste el cambio.
    item.isFavorite = !item.isFavorite;
    await item.save();

    // Responde con el estado actualizado del medio.
    return res.status(200).json({
      success: true,
      message: item.isFavorite
        ? "Media added to favorites successfully."
        : "Media removed from favorites successfully.",
      media: item,
    });
  } catch (error) {
    // Log en servidor para depuración; respuesta genérica al cliente.
    console.error(
      "Toggle Favorite Error:",
      error?.stack || error?.message || error,
    );

    return res.status(500).json({
      success: false,
      message:
        "An unexpected error occurred while updating the favorite status.",
    });
  }
};

/* -------- Toggle Trash -------- */
/**
 * Mueve un medio a la papelera o lo restaura (borrado lógico `isTrash`; NO borra el archivo).
 * Ruta: PATCH /api/media/:id/trash. Requiere `requireAuth` previo (`req.user.id`); errores de auth
 * (401, o 500 inesperado) los responde `requireAuth` antes de llegar al controlador.
 * Body esperado: `{ restore: boolean }` (`restore=true` restaura -> `isTrash=false`, `restore=false`
 * envía a papelera -> `isTrash=true`). Se lee con `req.body || {}` para tolerar body ausente;
 * si `restore` no es booleano responde 400 (incluso cuando el body venía vacío).
 * Flujo: validar ObjectId -> validar `restore` -> buscar por `_id` y `owner` (sin filtrar por
 * `isTrash`, así puede restaurar o mandar a papelera) -> si `item.isTrash === !restore` devuelve 200
 * sin escribir ("Media is already restored." / "Media is already in trash.") -> si cambia, asigna
 * `isTrash` (y en memoria `trashedAt`, ver nota) -> `save()`.
 *
 * NOTA sobre `trashedAt`: el código hace `item.trashedAt = ...`, pero `trashedAt` NO está declarado
 * en el schema `models/Media.js` (Mongoose aplica `strict: true` por defecto). Por eso Mongoose
 * NO lo marca como modificado, NO lo persiste en MongoDB y NO lo incluye en el JSON `media` de
 * la respuesta. Lo único que se guarda en BD es
 * `isTrash` (más `updatedAt` automático por `timestamps: true`).
 * Tampoco modifica `isFavorite` ni añade/quita referencias en `album.photos` de los álbumes.
 * Éxito: 200 `{ success: true, message, media: <documento Media> }`.
 * Errores propios: 400 (ID inválido o `restore` no booleano), 404 (medio no encontrado/no pertenece
 * al usuario), 500 (fallo inesperado).
 */
export const toggleTrash = async (req, res) => {
  try {
    // ID del medio recibido por parámetro de ruta.
    const { id } = req.params;

    // Valida que el ID tenga formato de ObjectId válido de MongoDB.
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "The provided media ID is invalid.",
      });
    }

    // `restore` indica la acción deseada: true = restaurar, false = mover a papelera.
    const { restore } = req.body || {};

    // Valida que `restore` sea booleano para evitar estados ambiguos.
    if (typeof restore !== "boolean") {
      return res.status(400).json({
        success: false,
        message: "The restore value must be a boolean.",
      });
    }

    // Busca el medio por ID asegurando que pertenezca al usuario autenticado.
    const item = await Media.findOne({ _id: id, owner: req.user?.id });

    // Si no existe o no pertenece al usuario, responde 404.
    if (!item) {
      return res.status(404).json({
        success: false,
        message: "The requested media could not be found.",
      });
    }

    // Si el estado solicitado ya coincide con el actual, evita una escritura innecesaria.
    if (item.isTrash === !restore) {
      return res.status(200).json({
        success: true,
        message: restore
          ? "Media is already restored."
          : "Media is already in trash.",
        media: item,
      });
    }

    // Actualiza el estado de papelera. La asignación a `trashedAt` queda solo en memoria:
    // `trashedAt` no existe en el schema de Media (strict: true), así que `save()` NO la persiste
    // y tampoco aparecerá en el JSON `media` devuelto (ver nota en el JSDoc).
    item.isTrash = !restore;
    item.trashedAt = restore ? null : new Date();

    // Persiste los cambios en la base de datos.
    await item.save();

    // Responde con el estado actualizado del medio.
    return res.status(200).json({
      success: true,
      message: restore
        ? "Media restored successfully."
        : "Media moved to trash successfully.",
      media: item,
    });
  } catch (error) {
    // Log en servidor para depuración; respuesta genérica al cliente.
    console.error(
      "Toggle Trash Error:",
      error?.stack || error?.message || error,
    );

    return res.status(500).json({
      success: false,
      message:
        "An unexpected error occurred while updating the media trash status.",
    });
  }
};

/* -------- Delete Media Permanently -------- */
/**
 * Elimina de forma permanente un medio que ya está en la papelera del usuario autenticado.
 * Ruta: DELETE /api/media/:id. Requiere `requireAuth` previo (`req.user.id`); errores de auth
 * (401, o 500 inesperado) los responde `requireAuth` antes de llegar al controlador.
 * Flujo: validar ObjectId -> buscar medio por `_id`, `owner` e `isTrash: true` (solo papelera) ->
 * si tiene `fileId` no vacío, eliminar archivo en ImageKit (si ImageKit responde 404 se continúa) ->
 * quitar referencias del medio en TODOS los álbumes con `$pull` (`Album.updateMany`) -> `deleteOne()`
 * del documento en MongoDB. El orden (ImageKit -> álbumes -> Media) evita borrar referencias de BD
 * si ImageKit falla con un error distinto de 404, pero no es una transacción única.
 * Éxito: 200 `{ success: true, message: "Media permanently deleted successfully." }` (sin `media`).
 * Errores propios: 400 (ID inválido), 404 (medio no encontrado en papelera/no pertenece al usuario),
 * 500 (`{ success: false, message }` genérico: fallo en ImageKit distinto de 404 —aborta antes de
 * tocar BD— o error inesperado en BD). Errores de auth (401/500) los emite `requireAuth`.
 */
export const deleteMediaPermanent = async (req, res) => {
  try {
    // ID del medio recibido por parámetro de ruta.
    const { id } = req.params;

    // Valida que el ID tenga formato de ObjectId válido de MongoDB.
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "The provided media ID is invalid.",
      });
    }

    // Busca el medio por ID, dueño y estado de papelera (solo se permite borrar lo que ya está en trash).
    const item = await Media.findOne({
      _id: id,
      owner: req.user?.id,
      isTrash: true,
    });

    // Si no existe, no pertenece al usuario o no está en papelera, responde 404.
    if (!item) {
      return res.status(404).json({
        success: false,
        message: "The requested media could not be found in trash.",
      });
    }

    // Si el medio tiene fileId en ImageKit, intenta eliminar el archivo remoto.
    if (item.fileId) {
      try {
        await imagekit.files.delete(item.fileId);
      } catch (error1) {
        // Si el archivo ya no existe en ImageKit, continúa con la limpieza en BD.
        if (error1?.status === 404) {
          console.warn(
            `[ImageKit] File not found. Continuing database cleanup: ${item.fileId}`,
          );
        } else {
          // Para otros errores de ImageKit, se registra y se propaga para abortar la operación.
          console.error("[ImageKit] File deletion failed:", error1?.message);
          throw error1;
        }
      }
    }

    // Elimina referencias al medio en cualquier álbum que lo contenga.
    await Album.updateMany(
      { photos: item._id },
      { $pull: { photos: item._id } },
    );

    // Elimina definitivamente el documento del medio en MongoDB.
    await item.deleteOne();

    return res.status(200).json({
      success: true,
      message: "Media permanently deleted successfully.",
    });
  } catch (error) {
    // Log en servidor para depuración; respuesta genérica al cliente.
    console.error(
      "Delete Media Permanently Error:",
      error?.stack || error?.message || error,
    );

    return res.status(500).json({
      success: false,
      message:
        "An unexpected error occurred while permanently deleting your media.",
    });
  }
};

/* -------- Get Storage Stats -------- */
/**
 * Devuelve estadísticas de almacenamiento del usuario autenticado.
 * Ruta: GET /api/media/stats. Requiere `requireAuth` previo (`req.user.id`).
 * Considera solo medios activos (`isTrash: false`) para los contadores de medios, imágenes,
 * vídeos, favoritos y bytes totales; `albumCount` cuenta todos los álbumes del usuario
 * (`Album.countDocuments`, los álbumes no tienen papelera).
 * Cálculo: carga todos los documentos activos en memoria y los filtra/reduce en JS (no usa
 * agregaciones de MongoDB). `imageCount = activeMedia.length - videoCount` (el schema solo admite
 * `"image"` o `"video"` en `mediaType`); `totalBytes` suma `size || 0` en bytes.
 * Éxito: 200 con los contadores en la RAÍZ de la respuesta (sin clave `stats`), que es el
 * contrato que consume `Sidebar` en el cliente:
 * `{ success: true, message: "Storage statistics retrieved successfully.", mediaCount,
 * imageCount, videoCount, favoriteCount, totalBytes, albumCount }`.
 * Errores: 401/500 de `requireAuth` y 500 propio (`{ success: false, message }`).
 */
export const getStorageStats = async (req, res) => {
  try {
    // ID del usuario autenticado, usado para acotar todas las consultas.
    const userId = req.user?.id;

    // Obtiene únicamente los medios activos (no eliminados ni en papelera).
    const activeMedia = await Media.find({ owner: userId, isTrash: false });

    // Cuenta los medios marcados como favoritos dentro de los activos.
    const favoriteCount = activeMedia.filter((p) => p.isFavorite).length;

    // Suma los tamaños en bytes de los medios activos (si size no existe, aporta 0).
    const totalBytes = activeMedia.reduce((sum, p) => sum + (p.size || 0), 0);

    // Cuenta todos los álbumes pertenecientes al usuario.
    const albumCount = await Album.countDocuments({ owner: userId });

    // Cuenta los videos activos; el resto de activos se consideran imágenes.
    const videoCount = activeMedia.filter(
      (p) => p.mediaType === "video",
    ).length;

    // Deriva el número de imágenes como la diferencia entre activos y videos.
    const imageCount = activeMedia.length - videoCount;

    // Responde con los contadores calculados.
    return res.status(200).json({
      success: true,
      message: "Storage statistics retrieved successfully.",
      mediaCount: activeMedia.length,
      imageCount,
      videoCount,
      favoriteCount,
      totalBytes,
      albumCount,
    });
  } catch (error) {
    // Log en servidor para depuración; respuesta genérica al cliente.
    console.error(
      "Get Storage Stats Error:",
      error?.stack || error?.message || error,
    );

    return res.status(500).json({
      success: false,
      message:
        "An unexpected error occurred while retrieving storage statistics.",
    });
  }
};

/* -------- Empty Trash -------- */
/**
 * Vacía la papelera del usuario autenticado, eliminando de forma permanente todos sus medios en papelera.
 * Ruta: DELETE /api/media/trash/empty (declarada en mediaRoutes.js ANTES de `/:id` para que no colisione).
 * Requiere `requireAuth` previo (`req.user.id`); errores de auth (401/500) los responde `requireAuth`.
 * Flujo: buscar medios con `{ owner: req.user.id, isTrash: true }` -> para cada uno, EN SECUENCIAL (`for...of`):
 * eliminar en ImageKit con `item.fileId` (a diferencia de `deleteMediaPermanent`, aquí NO se comprueba
 * antes `if (item.fileId)`: llama a `imagekit.files.delete` siempre; si responde 404 continúa y cualquier
 * otro error aborta el bucle lanzando la excepción) -> `$pull` de la referencia en álbumes -> `deleteOne()` en MongoDB.
 * Éxito: 200 `{ success: true, message }` SIN contador numérico ni lista `media`; el mensaje es:
 * - `"Your trash is already empty."` (si no había ninguno)
 * - `"Trash emptied successfully. Item removed."` (si había 1)
 * - `"Trash emptied successfully. N items removed."` (si había N > 1)
 * Errores: 401/500 de `requireAuth` y 500 `{ success: false, message: "An unexpected error occurred
 * while emptying your trash." }` (fallo en ImageKit distinto de 404 o error en BD).
 * IMPORTANTE (no transaccional): si aborta en el elemento k-ésimo, los 0..k-1 ya eliminados NO se
 * recuperan y en BD quedan los restantes en papelera, aunque el cliente reciba un único 500 genérico.
 */
export const emptyTrash = async (req, res) => {
  try {
    // Obtiene todos los medios en papelera que pertenecen al usuario autenticado.
    const trashedMedia = await Media.find({
      owner: req.user?.id,
      isTrash: true,
    });

    // Procesa cada medio de forma secuencial (uno tras otro), abortando en el primer fallo no-404.
    for (const item of trashedMedia) {
      try {
        // Elimina el archivo remoto en ImageKit usando su fileId.
        await imagekit.files.delete(item.fileId);
      } catch (error1) {
        // Si el archivo ya no existe en ImageKit, continúa con la limpieza en BD.
        if (error1?.status === 404) {
          console.warn(
            `[ImageKit] File not found. Continuing database cleanup: ${item.fileId}`,
          );
        } else {
          // Para otros errores de ImageKit, se registra y se propaga para abortar.
          console.error("[ImageKit] File deletion failed:", error1?.message);

          throw error1;
        }
      }

      // Elimina las referencias al medio en los álbumes que lo contengan.
      await Album.updateMany(
        { photos: item._id },
        { $pull: { photos: item._id } },
      );

      // Borra definitivamente el documento del medio en MongoDB.
      await item.deleteOne();
    }

    // Responde indicando cuántos medios se eliminaron (o si la papelera ya estaba vacía).
    return res.status(200).json({
      success: true,
      message:
        trashedMedia.length === 0
          ? "Your trash is already empty."
          : trashedMedia.length === 1
            ? "Trash emptied successfully. Item removed."
            : `Trash emptied successfully. ${trashedMedia.length} items removed.`,
    });
  } catch (error) {
    // Log en servidor para depuración; respuesta genérica al cliente.
    console.error(
      "Empty Trash Error:",
      error?.stack || error?.message || error,
    );

    return res.status(500).json({
      success: false,
      message: "An unexpected error occurred while emptying your trash.",
    });
  }
};

/* -------- Get Trash -------- */
/**
 * Lista los medios del usuario autenticado que están en la papelera (`isTrash: true`).
 * Ruta: GET /api/media/trash. Requiere `requireAuth` previo (`req.user.id`).
 * El código consulta con `.sort({ trashedAt: -1 })`, PERO `trashedAt` NO está definido en el
 * schema de `Media` (ver nota en `toggleTrash`), por lo que no se guarda en MongoDB. Al no
 * existir ese campo en los documentos, MongoDB no puede ordenar realmente por "fecha de envío
 * a papelera": el orden devuelto queda sujeto al orden natural/del índice que use la consulta
 * y NO está garantizado que sean los más recientes primero (pendiente añadir `trashedAt` al schema).
 * `counts` se calcula en memoria sobre esa lista: `{ totalTrash, totalImages, totalVideos }`.
 * Éxito: 200 `{ success: true, message: "Trash media retrieved successfully." (o "No trashed
 * media found." si está vacía), counts, media }`.
 * Errores: 401/500 de `requireAuth` y 500 propio (`{ success: false, message }`) al recuperar la papelera.
 */
export const getTrash = async (req, res) => {
  try {
    // Busca solo los medios en papelera del usuario. Intenta ordenar por `trashedAt` desc, pero ese
    // campo no existe en el schema Media (no persistido), así que el orden no queda garantizado por fecha.
    const media = await Media.find({
      owner: req.user?.id,
      isTrash: true,
    }).sort({ trashedAt: -1 });

    // Contadores calculados sobre los medios en papelera.
    const counts = media.reduce(
      (result, item) => {
        result.totalTrash++;

        if (item.mediaType === "image") {
          result.totalImages++;
        } else if (item.mediaType === "video") {
          result.totalVideos++;
        }

        return result;
      },
      {
        totalTrash: 0,
        totalImages: 0,
        totalVideos: 0,
      },
    );

    return res.status(200).json({
      success: true,
      message:
        media.length === 0
          ? "No trashed media found."
          : "Trash media retrieved successfully.",
      counts,
      media,
    });
  } catch (error) {
    // Log en servidor para depuración; respuesta genérica al cliente.
    console.error("Get Trash Error:", error?.stack || error?.message || error);

    return res.status(500).json({
      success: false,
      message: "An unexpected error occurred while retrieving your trash.",
    });
  }
};

