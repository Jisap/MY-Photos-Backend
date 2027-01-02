import Album from "../models/Album.js";
import mongoose from "mongoose";
import Media from "../models/Media.js";

/* -------- Create Album -------- */
/**
 * Crea un álbum para el usuario autenticado, con título, descripción opcional
 * y una lista opcional de fotos a asociar.
 * Requiere middleware de auth que exponga `req.user.id` (propietario del álbum).
 * Flujo: validar el cuerpo -> validar y resolver photoIds (si se envían) ->
 * verificar unicidad del título por usuario -> crear el álbum -> devolver el
 * álbum poblado con owner y fotos.
 * Errores: 400 (datos inválidos o fotos inexistentes/no disponibles),
 * 409 (título duplicado para el mismo usuario), 500 (fallo inesperado).
 */
export const createAlbum = async (req, res) => {
  try {
    // Extraemos los campos enviados en el cuerpo (JSON) de la solicitud.
    const { title, description, photoIds } = req.body;

    // --- 1. Validación del título ---
    // Debe ser un string; se usa trim() más abajo para rechazar valores en blanco.
    if (typeof title !== "string") {
      return res.status(400).json({
        success: false,
        message: "Album title must be a valid string.",
      });
    }

    // El título es obligatorio (no puede estar vacío ni contener solo espacios).
    if (!title.trim()) {
      return res.status(400).json({
        success: false,
        message: "Album title is required.",
      });
    }

    // Lista final de IDs de fotos válidas que se asociarán al álbum.
    let validPhotos = [];

    // --- 2. Validación y resolución de photoIds (opcional) ---
    // Si el cliente envía photoIds, se valida su formato y existencia antes de asociarlas.
    if (photoIds !== undefined) {
      // photoIds debe ser un arreglo.
      if (!Array.isArray(photoIds)) {
        return res.status(400).json({
          success: false,
          message: "Photo IDs must be provided as an array.",
        });
      }

      // Cada elemento debe ser un string (ID en formato texto).
      if (photoIds.some((photoId) => typeof photoId !== "string")) {
        return res.status(400).json({
          success: false,
          message: "All photo IDs must be provided as strings.",
        });
      }

      // Cada ID debe ser un ObjectId válido de MongoDB.
      if (
        photoIds.some((photoId) => !mongoose.Types.ObjectId.isValid(photoId))
      ) {
        return res.status(400).json({
          success: false,
          message: "One or more photo IDs are invalid.",
        });
      }

      // Eliminamos duplicados para evitar referencias repetidas en el álbum.
      const uniquePhotoIds = [...new Set(photoIds)];

      // Buscamos solo medios que pertenezcan al usuario y no estén en papelera.
      const foundPhotos = await Media.find({
        _id: { $in: uniquePhotoIds },
        owner: req.user?.id,
        isTrash: false,
      }).select("_id");

      // Si falta alguno, se rechaza la petición para no asociar fotos inválidas/ajenas.
      if (foundPhotos.length !== uniquePhotoIds.length) {
        return res.status(400).json({
          success: false,
          message:
            "One or more selected photos were not found or are unavailable.",
        });
      }

      // Usamos los IDs únicos ya validados para crear el álbum.
      validPhotos = uniquePhotoIds;
    }

    // --- 3. Verificación de unicidad del título (por usuario) ---
    // Escapamos caracteres especiales de regex para comparar el título de forma literal,
    // y usamos la opción "i" para que la comparación sea case-insensitive.
    const escapedTitle = title.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

    const existingAlbum = await Album.findOne({
      title: { $regex: `^${escapedTitle}$`, $options: "i" },
      owner: req.user?.id,
    });

    // 409 Conflict: ya existe un álbum con el mismo título para este usuario.
    if (existingAlbum) {
      return res.status(409).json({
        success: false,
        message: "An album with this title already exists.",
      });
    }

    // --- 4. Creación del álbum ---
    // Se guarda el título/descripcion normalizados y las fotos validadas (si las hay).
    const album = await Album.create({
      title: title.trim(),
      description: typeof description === "string" ? description.trim() : "",
      owner: req.user?.id,
      photos: validPhotos,
    });

    // --- 5. Carga del álbum creado con datos relacionados ---
    // Se popula owner (datos básicos) y photos (solo no-trash, campos útiles para UI).
    const populated = await Album.findById(album._id)
      .populate("owner", "name email")
      .populate({
        path: "photos",
        match: { isTrash: false },
        select: "thumbnailUrl url mediaType title",
      });

    // 201 Created: devuelve el álbum (poblado si está disponible) y un mensaje acorde.
    return res.status(201).json({
      success: true,
      message:
        validPhotos.length > 0
          ? "Album created and photos added successfully."
          : "Album created successfully. No photos were added.",
      album: populated || album,
    });
  } catch (error) {
    // Registramos el error en el servidor para depuración, sin exponer detalles internos al cliente.
    console.error(
      "Create Album Error:",
      error?.stack || error?.message || error,
    );

    return res.status(500).json({
      success: false,
      message: "An unexpected error occurred while creating the album.",
    });
  }
};

/* -------- Get My Albums -------- */
/**
 * Obtiene los álbumes del usuario autenticado.
 * Requiere middleware de auth que exponga `req.user.id`.
 * Flujo: consultar álbumes por dueño -> poblar owner y fotos (solo no-trash)
 * -> ordenar por última actualización (desc) -> devolver lista y conteo.
 * Errores: 500 (fallo inesperado al consultar los álbumes).
 */
export const getMyAlbums = async (req, res) => {
  try {
    // Busca todos los álbumes del usuario autenticado, incluyendo datos útiles para la UI.
    const albums = await Album.find({ owner: req.user?.id })
      // Incluye datos básicos del propietario (sin exponer campos sensibles).
      .populate("owner", "name email")
      // Incluye las fotos del álbum, filtrando las que están en papelera.
      .populate({
        path: "photos",
        match: { isTrash: false },
        select: "thumbnailUrl url mediaType title",
      })
      // Ordena por fecha de actualización (más recientes primero).
      .sort({ updatedAt: -1 });

    // 200 OK: devuelve la lista (posiblemente vacía) y el total de álbumes.
    return res.status(200).json({
      success: true,
      message:
        albums.length === 0
          ? "No albums found."
          : albums.length === 1
            ? "Album retrieved successfully."
            : "Albums retrieved successfully.",
      count: albums.length,
      albums,
    });
  } catch (error) {
    // Registramos el error en el servidor para depuración; respuesta genérica al cliente.
    console.error(
      "Get My Albums Error:",
      error?.stack || error?.message || error,
    );

    return res.status(500).json({
      success: false,
      message: "An unexpected error occurred while retrieving your albums.",
    });
  }
};

/* -------- Get Album By ID -------- */
/**
 * Obtiene un álbum por su ID para el usuario autenticado.
 * Requiere middleware de auth que exponga `req.user.id` y el parámetro de ruta `id`.
 * Flujo: validar ObjectId -> buscar el álbum por id y dueño -> poblar owner y
 * fotos (solo no-trash, ordenadas por fecha desc) -> devolver el álbum.
 * Errores: 400 (ID inválido), 404 (álbum no encontrado/no pertenece al usuario),
 * 500 (fallo inesperado).
 */
export const getAlbumById = async (req, res) => {
  try {
    // ID del álbum recibido por parámetro de ruta.
    const { id } = req.params;

    // Valida que el ID tenga formato de ObjectId válido de MongoDB.
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "The provided album ID is invalid.",
      });
    }

    // Busca el álbum por ID asegurando que pertenezca al usuario autenticado,
    // e incluye datos relacionados útiles para la UI.
    const album = await Album.findOne({ _id: id, owner: req.user?.id })
      // Incluye datos básicos del propietario.
      .populate("owner", "name email")
      // Incluye las fotos del álbum (excluye papelera) ordenadas por más recientes primero.
      .populate({
        path: "photos",
        match: { isTrash: false },
        options: { sort: { createdAt: -1 } },
      })
      .sort({ updatedAt: -1 });

    // Si no existe o no pertenece al usuario, responde 404.
    if (!album) {
      return res.status(404).json({
        success: false,
        message: "The requested album could not be found.",
      });
    }

    // 200 OK: devuelve el álbum encontrado.
    return res.status(200).json({
      success: true,
      message: "Album retrieved successfully.",
      album,
    });
  } catch (error) {
    // Registramos el error en el servidor para depuración; respuesta genérica al cliente.
    console.error(
      "Get Album By ID Error:",
      error?.stack || error?.message || error,
    );

    return res.status(500).json({
      success: false,
      message: "An unexpected error occurred while retrieving the album.",
    });
  }
};

/* -------- Delete Album -------- */
/**
 * Elimina un álbum del usuario autenticado.
 * Requiere middleware de auth que exponga `req.user.id` y el parámetro de ruta `id`.
 * Flujo: validar ObjectId -> buscar y eliminar el álbum por id y dueño ->
 * responder éxito o 404 si no existe/no pertenece al usuario.
 * Errores: 400 (ID inválido), 404 (álbum no encontrado/no pertenece al usuario),
 * 500 (fallo inesperado).
 */
export const deleteAlbum = async (req, res) => {
  try {
    // ID del álbum recibido por parámetro de ruta.
    const { id } = req.params;

    // Valida que el ID tenga formato de ObjectId válido de MongoDB.
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "The provided album ID is invalid.",
      });
    }

    // Busca y elimina en una sola operación, asegurando que el álbum pertenezca al usuario.
    const album = await Album.findOneAndDelete({
      _id: id,
      owner: req.user?.id,
    });

    // Si no existe o no pertenece al usuario, responde 404.
    if (!album) {
      return res.status(404).json({
        success: false,
        message: "The requested album could not be found.",
      });
    }

    // 200 OK: el álbum fue eliminado correctamente.
    return res.status(200).json({
      success: true,
      message: "Album deleted successfully.",
    });
  } catch (error) {
    // Registramos el error en el servidor para depuración; respuesta genérica al cliente.
    console.error(
      "Delete Album Error:",
      error?.stack || error?.message || error,
    );

    return res.status(500).json({
      success: false,
      message: "An unexpected error occurred while deleting the album.",
    });
  }
};

/* -------- Add Photos To Album -------- */
/**
 * Añade una o varias fotos a un álbum existente del usuario autenticado.
 * Requiere middleware de auth que exponga `req.user.id` y el parámetro de ruta `id`.
 * Espera en el body: `photoIds` (arreglo no vacío de IDs de medios en formato string).
 * Flujo: validar ObjectId -> validar photoIds -> buscar el álbum por id y dueño ->
 * verificar que las fotos existan, pertenezcan al usuario y no estén en papelera ->
 * fusionar sin duplicados con las fotos actuales -> guardar -> devolver el álbum
 * poblado con fotos (solo no-trash).
 * Errores: 400 (ID o photoIds inválidos, fotos inexistentes/no disponibles/ajenas),
 * 404 (álbum no encontrado/no pertenece al usuario), 500 (fallo inesperado).
 */
export const addPhotosToAlbum = async (req, res) => {
  try {
    // ID del álbum recibido por parámetro de ruta.
    const { id } = req.params;

    // Valida que el ID tenga formato de ObjectId válido de MongoDB.
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "The provided album ID is invalid.",
      });
    }

    // --- 1. Validación de photoIds ---
    // Extraemos la lista de IDs del cuerpo (JSON); se usa `|| {}` para tolerar un body ausente.
    const { photoIds } = req.body || {};

    // photoIds debe ser un arreglo.
    if (!Array.isArray(photoIds)) {
      return res.status(400).json({
        success: false,
        message: "Photo IDs must be provided as an array.",
      });
    }

    // Debe incluir al menos una foto para evitar una actualización vacía.
    if (photoIds.length === 0) {
      return res.status(400).json({
        success: false,
        message: "Please provide at least one photo ID.",
      });
    }

    // Cada elemento debe ser un string (ID en formato texto).
    if (photoIds.some((photoId) => typeof photoId !== "string")) {
      return res.status(400).json({
        success: false,
        message: "All photo IDs must be provided as strings.",
      });
    }

    // Cada ID debe ser un ObjectId válido de MongoDB.
    if (photoIds.some((photoId) => !mongoose.Types.ObjectId.isValid(photoId))) {
      return res.status(400).json({
        success: false,
        message: "One or more photo IDs are invalid.",
      });
    }

    // --- 2. Búsqueda del álbum (por id y dueño) ---
    // Busca el álbum asegurando que pertenezca al usuario autenticado.
    const album = await Album.findOne({ _id: id, owner: req.user?.id });

    // Si no existe o no pertenece al usuario, responde 404.
    if (!album) {
      return res.status(404).json({
        success: false,
        message: "The requested album could not be found.",
      });
    }

    // --- 3. Validación y resolución de las fotos ---
    // Eliminamos duplicados para no consultar referencias repetidas.
    const uniquePhotoIds = [...new Set(photoIds)];

    // Buscamos solo medios que pertenezcan al usuario y no estén en papelera.
    const validPhotos = await Media.find({
      _id: { $in: uniquePhotoIds },
      owner: req.user?.id,
      isTrash: false,
    }).select("_id");

    // Si falta alguno, se rechaza la petición para no asociar fotos inválidas/ajenas.
    if (validPhotos.length !== uniquePhotoIds.length) {
      return res.status(400).json({
        success: false,
        message:
          "Some selected photos are invalid, unavailable, or do not belong to your account.",
      });
    }

    // --- 4. Actualización del álbum ---
    // Fusionamos las fotos ya asociadas con las nuevas, normalizando a string y
    // usando un Set para evitar referencias duplicadas en el álbum.
    const updatedPhotos = Array.from(
      new Set([...album.photos.map((p) => p.toString()), ...photoIds]),
    );

    // Asignamos la lista resultante y persistimos los cambios.
    album.photos = updatedPhotos;

    await album.save();

    // --- 5. Carga del álbum actualizado con datos relacionados ---
    // Se popula photos filtrando las que están en papelera.
    const populated = await Album.findById(id).populate({
      path: "photos",
      match: { isTrash: false },
    });

    // 200 OK: devuelve el álbum actualizado con las fotos disponibles.
    return res.status(200).json({
      success: true,
      message: "Media added to the album successfully.",
      album: populated,
    });
  } catch (error) {
    // Registramos el error en el servidor para depuración; respuesta genérica al cliente.
    console.error(
      "Add Photos To Album Error:",
      error?.stack || error?.message || error,
    );

    return res.status(500).json({
      success: false,
      message: "An unexpected error occurred while adding photos to the album.",
    });
  }
};

/* -------- Remove Photos From Album -------- */
/**
 * Quita UNA foto de un álbum existente del usuario autenticado (sin eliminar el medio
 * de la colección Media; solo desasocia su referencia de `album.photos`).
 * Ruta: DELETE /api/albums/:id/photos/:photoId (a pesar del nombre del controlador en
 * plural, recibe un único `photoId` por llamada, no un array). Requiere `requireAuth`
 * previo (`req.user.id`, errores 401/500 antes del controlador).
 * Flujo: validar ambos ObjectId -> buscar el álbum por id y dueño -> comprobar
 * que la foto esté asociada -> filtrar su referencia -> `album.save()` -> volver a
 * buscar con `Album.findById` y devolver el álbum con `photos` pobladas (documentos
 * Media completos, sin `select` de campos, excluyendo `isTrash: true` y ordenados por
 * `createdAt` desc, igual que `getAlbumById`, a diferencia de `addPhotosToAlbum` que
 * en su populate no ordena por `createdAt`).
 * Nota de concurrencia: modifica el array en memoria y guarda con `album.save()` sobre el
 * documento leído (no un `$pull` atómico por operación). Por eso el cliente (`AlbumDetailPage`)
 * hace el quitar-en-lote en serie (`for...of`) para evitar escrituras simultáneas sobre el
 * mismo álbum, mientras que papelera/favorito sí las paraleliza con `Promise.allSettled`.
 * Errores: 400 (ID de álbum o de foto inválidos), 404 (álbum no encontrado/no
 * pertenece al usuario, o foto no asociada al álbum), 500 (fallo inesperado).
 */
export const removePhotosFromAlbum = async (req, res) => {
  try {
    // IDs del álbum y de la foto recibidos por parámetro de ruta.
    const { id, photoId } = req.params;

    // --- 1. Validación de ObjectIds ---
    // Valida que el ID del álbum tenga formato de ObjectId válido de MongoDB.
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "The provided album ID is invalid.",
      });
    }

    // Valida que el ID de la foto tenga formato de ObjectId válido de MongoDB.
    if (!mongoose.Types.ObjectId.isValid(photoId)) {
      return res.status(400).json({
        success: false,
        message: "The provided photo ID is invalid.",
      });
    }

    // --- 2. Búsqueda del álbum (por id y dueño) ---
    // Busca el álbum asegurando que pertenezca al usuario autenticado.
    const album = await Album.findOne({ _id: id, owner: req.user?.id });

    // Si no existe o no pertenece al usuario, responde 404.
    if (!album) {
      return res.status(404).json({
        success: false,
        message: "The requested album could not be found.",
      });
    }

    // --- 3. Verificación y eliminación de la referencia ---
    // Normalizamos a string para comparar los ObjectId del array con `photoId`.
    const photoExists = album.photos.some((p) => p.toString() === photoId);

    // Si la foto no está en el álbum, responde 404 en lugar de guardar sin cambios.
    if (!photoExists) {
      return res.status(404).json({
        success: false,
        message: "The requested photo could not be found in this album.",
      });
    }

    // Excluimos solo la referencia a la foto indicada, conservando las demás.
    album.photos = album.photos.filter((p) => p.toString() !== photoId);

    // Persistimos la lista actualizada de fotos del álbum.
    await album.save();

    // --- 4. Carga del álbum actualizado con datos relacionados ---
    // Poblamos `photos` como documentos Media (la UI espera _id, url, thumbnailUrl...)
    // excluyendo papelera y ordenados por más recientes primero, igual que getAlbumById.
    const populated = await Album.findById(id).populate({
      path: "photos",
      match: { isTrash: false },
      options: { sort: { createdAt: -1 } },
    });

    // 200 OK: devuelve el álbum actualizado con las fotos disponibles.
    return res.status(200).json({
      success: true,
      message: "Photo removed from the album successfully.",
      album: populated,
    });
  } catch (error) {
    // Registramos el error en el servidor para depuración; respuesta genérica al cliente.
    console.error(
      "Remove Photos From Album Error:",
      error?.stack || error?.message || error,
    );

    return res.status(500).json({
      success: false,
      message:
        "An unexpected error occurred while removing the photo from the album.",
    });
  }
};