import { imagekit, toFile } from "../config/imageKit.js";
import { imagekitUrlEndpoint, projectName } from "../config/env.js";
import Media from "../models/Media.js";
//import Album from "../models/Album.js";
//import mongoose from "mongoose";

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
    // Filtros base: solo medios del dueño y que no estén en papelera.
    const { favorite, q, type } = req.query;
    const filter = { owner: req.user?.id, isTrash: false };

    // Filtro opcional: solo favoritos.
    if (favorite === "true") {
      filter.isFavorite = true;
    }

    // Filtro opcional: por tipo de medio.
    if (type === "video" || type === "image") {
      filter.mediaType = type;
    }

    // Búsqueda opcional por texto: título u objetos detectados (regex, sin mayús/minús).
    if (q && typeof q === "string" && q.trim()) {
      const searchTerm = q.trim();

      filter.$or = [
        { title: { $regex: searchTerm, $options: "i" } },
        { objects: { $regex: searchTerm, $options: "i" } },
      ];
    }

    // Consulta ordenada por más reciente primero.
    const media = await Media.find(filter).sort({ createdAt: -1 });

    // Contadores calculados sobre el conjunto ya filtrado.
    const counts = media.reduce(
      (result, item) => {
        result.totalMedia++;

        if (item.mediaType === "image") {
          result.totalImages++;
        } else if (item.mediaType === "video") {
          result.totalVideos++;
        }

        return result;
      },
      {
        totalMedia: 0,
        totalImages: 0,
        totalVideos: 0,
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
