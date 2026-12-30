import Album from "../models/Album.js";
import mongoose from "mongoose";
import Media from "../models/Media.js";

/* -------- Create Album -------- */
export const createAlbum = async (req, res) => {
  try {
    const { title, description, photoIds } = req.body;

    if (typeof title !== "string") {
      return res.status(400).json({
        success: false,
        message: "Album title must be a valid string.",
      });
    }

    if (!title.trim()) {
      return res.status(400).json({
        success: false,
        message: "Album title is required.",
      });
    }

    let validPhotos = [];

    if (photoIds !== undefined) {
      if (!Array.isArray(photoIds)) {
        return res.status(400).json({
          success: false,
          message: "Photo IDs must be provided as an array.",
        });
      }

      if (photoIds.some((photoId) => typeof photoId !== "string")) {
        return res.status(400).json({
          success: false,
          message: "All photo IDs must be provided as strings.",
        });
      }

      if (
        photoIds.some((photoId) => !mongoose.Types.ObjectId.isValid(photoId))
      ) {
        return res.status(400).json({
          success: false,
          message: "One or more photo IDs are invalid.",
        });
      }

      const uniquePhotoIds = [...new Set(photoIds)];

      const foundPhotos = await Media.find({
        _id: { $in: uniquePhotoIds },
        owner: req.user?.id,
        isTrash: false,
      }).select("_id");

      if (foundPhotos.length !== uniquePhotoIds.length) {
        return res.status(400).json({
          success: false,
          message:
            "One or more selected photos were not found or are unavailable.",
        });
      }

      validPhotos = uniquePhotoIds;
    }

    const escapedTitle = title.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

    const existingAlbum = await Album.findOne({
      title: { $regex: `^${escapedTitle}$`, $options: "i" },
      owner: req.user?.id,
    });

    if (existingAlbum) {
      return res.status(409).json({
        success: false,
        message: "An album with this title already exists.",
      });
    }

    const album = await Album.create({
      title: title.trim(),
      description: typeof description === "string" ? description.trim() : "",
      owner: req.user?.id,
      photos: validPhotos,
    });

    const populated = await Album.findById(album._id)
      .populate("owner", "name email")
      .populate({
        path: "photos",
        match: { isTrash: false },
        select: "thumbnailUrl url mediaType title",
      });

    return res.status(201).json({
      success: true,
      message:
        validPhotos.length > 0
          ? "Album created and photos added successfully."
          : "Album created successfully. No photos were added.",
      album: populated || album,
    });
  } catch (error) {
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