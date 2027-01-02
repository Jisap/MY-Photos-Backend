import { imagekit, toFile } from "../config/imageKit.js";
import { imagekitUrlEndpoint, projectName } from "../config/env.js";
import Media from "../models/Media.js";
import Album from "../models/Album.js";
import mongoose from "mongoose";

/* -------- Upload Media -------- */
/**
 * Sube uno o varios archivos a ImageKit y registra sus metadatos en MongoDB.
 * Requiere middleware previo de subida (multer) que exponga `req.files` y
 * middleware de auth que exponga `req.user.id` (propietario del medio).
 * Flujo: validar archivos -> subir cada archivo a ImageKit -> construir
 * thumbnail URL -> extraer etiquetas de IA (si existen) -> guardar en Media.
 * Errores: 400 (archivos ausentes/vacíos), 500 (fallo inesperado).
 */
export const uploadMedia = async (req, res) => {
  try {
    // `req.files` lo proporciona multer (upload de múltiples archivos).
    const files = req.files;

    // Validación básica: debe existir la colección de archivos y no estar vacía.
    if (!files) {
      return res.status(400).json({
        success: false,
        message: "No files were provided.",
      });
    }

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

      // Parámetros de subida: carpeta por tipo (Photos/Videos) dentro del proyecto.
      const uploadParams = {
        file: fileObj,
        fileName: `${Date.now()}-${file.originalname}`,
        folder: isVideo ? `/${projectName}/Videos` : `/${projectName}/Photos`,
        useUniqueFileName: true,
        responseFields: ["tags"],
      };

      // Sube el archivo a ImageKit y obtiene la respuesta con URL/fileId/metadatos.
      const ikRes = await imagekit.files.upload(uploadParams);

      // Construye la URL del thumbnail usando una transformación de ancho (400px).
      // Para video se usa el frame de thumbnail generado por ImageKit.
      const title = file.originalname;
      const endpoint = imagekitUrlEndpoint;
      const imagePath = ikRes.filePath.replace(/^\/+/, "");
      const transformation = "tr:w-400";
      const thumbnailUrl = isVideo
        ? `${endpoint}/${transformation}/${imagePath}/ik-thumbnail.jpg`
        : `${endpoint}/${transformation}/${imagePath}`;

      // Extrae etiquetas detectadas por IA (si ImageKit las devuelve) para guardarlas.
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
 * Lista los medios del usuario autenticado (excluye los que están en papelera).
 * Requiere middleware de auth que exponga `req.user.id`.
 * Filtros opcionales por query: `favorite=true`, `type=image|video`, `q` (busca
 * por título u objetos detectados, case-insensitive).
 * Devuelve la lista ordenada por fecha (desc) y contadores (total/imagenes/videos)
 * calculados sobre el resultado filtrado.
 */
export const getMedia = async (req, res) => {
  try {
    // Filtros base: solo medios del dueño 
    // y que no estén en papelera.
    const { favorite, q, type } = req.query;                  // Desestructuración de query: favourite, q (search), type (image|video).
    const filter = { owner: req.user?.id, isTrash: false };   // Filtro base: solo medios del dueño y que no estén en papelera.

    // Filtro opcional: solo favoritos.
    if (favorite === "true") {                                // Si favourite es true, se filtra por favourite.
      filter.isFavorite = true;
    }

    // Filtro opcional: por tipo de medio.
    if (type === "video" || type === "image") {               // Si type es video o image, se filtra por tipo de medio.
      filter.mediaType = type;
    }

    // Búsqueda opcional por texto: título u objetos detectados 
    // (regex, sin mayús/minús).
    if (q && typeof q === "string" && q.trim()) {             // Si q es un string no vacío, se filtra por título u objetos detectados.
      // Escapa metacaracteres de regex para que búsquedas literales como "a+b" o "(1)"
      // se traten como texto plano y no provoquen un RegexParseError (500) en MongoDB.
      const searchTerm = q.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

      filter.$or = [                                          // $or: operador lógico que permite buscar en múltiples campos.
        { title: { $regex: searchTerm, $options: "i" } },     // Busca el término en el título (i = case-insensitive).
        { objects: { $regex: searchTerm, $options: "i" } },   // Busca el término en los objetos detectados (i = case-insensitive).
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
 * Alterna el estado de favorito de un medio del usuario autenticado.
 * Requiere middleware de auth que exponga `req.user.id` y el parámetro de ruta `id`.
 * Flujo: validar ObjectId -> buscar el medio por id y dueño -> invertir isFavorite -> guardar.
 * Errores: 400 (ID inválido), 404 (medio no encontrado/no pertenece al usuario), 500 (fallo inesperado).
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
 * Mueve un medio a la papelera o lo restaura, según el valor de `restore`.
 * Requiere middleware de auth que exponga `req.user.id` y el parámetro de ruta `id`.
 * Espera en el body: `restore` (boolean). `restore=true` restaura, `restore=false` envía a papelera.
 * Flujo: validar ObjectId -> validar body -> buscar medio por id y dueño -> evitar cambios redundantes
 * -> actualizar isTrash/trashedAt -> guardar.
 * Errores: 400 (ID inválido o restore no booleano), 404 (medio no encontrado/no pertenece al usuario),
 * 500 (fallo inesperado).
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

    // Actualiza el estado de papelera y la marca de tiempo asociada.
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
 * Requiere middleware de auth que exponga `req.user.id` y el parámetro de ruta `id`.
 * Flujo: validar ObjectId -> buscar medio por id, dueño y en papelera -> eliminar archivo en ImageKit
 * (si existe fileId; si ImageKit responde 404 se continúa) -> quitar referencias del medio en álbumes
 * -> eliminar el documento en MongoDB.
 * Errores: 400 (ID inválido), 404 (medio no encontrado en papelera/no pertenece al usuario),
 * 500 (fallo en ImageKit distinto de 404 o error inesperado).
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
 * Requiere middleware de auth que exponga `req.user.id`.
 * Considera solo medios activos (excluye los que están en papelera) para los contadores
 * de medios, imágenes, videos, favoritos y bytes totales; los álbumes cuentan todos los
 * del usuario.
 * Errores: 500 (fallo inesperado al consultar las estadísticas).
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
 * Requiere middleware de auth que exponga `req.user.id`.
 * Flujo: buscar medios con isTrash=true -> para cada uno, eliminar archivo en ImageKit (si responde 404
 * se continúa con la limpieza; otros errores abortan) -> quitar referencias en álbumes -> borrar documento.
 * Errores: 500 (fallo en ImageKit distinto de 404 o error inesperado).
 */
export const emptyTrash = async (req, res) => {
  try {
    // Obtiene todos los medios en papelera que pertenecen al usuario autenticado.
    const trashedMedia = await Media.find({
      owner: req.user?.id,
      isTrash: true,
    });

    // Procesa cada medio de forma secuencial para garantizar limpieza completa.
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
 * Lista los medios del usuario autenticado que están en la papelera.
 * Requiere middleware de auth que exponga `req.user.id`.
 * Devuelve la lista ordenada por fecha de envío a papelera (desc) y contadores
 * (totalTrash/imagenes/videos) calculados sobre el resultado.
 * Errores: 500 (fallo inesperado al recuperar la papelera).
 */
export const getTrash = async (req, res) => {
  try {
    // Busca solo los medios en papelera del usuario, más recientes primero.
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

