
const express = require('express');
const { authenticate, requireVerified } = require('../middleware/auth');
const upload = require('../middleware/upload');
const { uploadImage } = require('../services/cloudinary');
const { query } = require('../db');
const { AppError, asyncHandler, ok } = require('../utils/respond');

const router = express.Router();

// Customers can upload images.
// Technicians must be verified before uploading.
function allowMediaUploader(req, res, next) {
  if (req.user.role === 'CUSTOMER') {
    return next();
  }

  if (req.user.role === 'TECHNICIAN') {
    return requireVerified(req, res, next);
  }

  return next(
    new AppError(403, 'FORBIDDEN', 'You are not allowed to upload media')
  );
}

// Handle file-upload errors.
function handleUpload(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (!err) return next();

    if (err.code === 'LIMIT_FILE_SIZE') {
      return next(
        new AppError(413, 'PAYLOAD_TOO_LARGE', 'Image must not exceed 5 MB')
      );
    }

    next(err);
  });
}

// POST /media
router.post(
  '/media',
  authenticate,
  allowMediaUploader,
  handleUpload,
  asyncHandler(async (req, res) => {
    if (!req.file) {
      throw new AppError(400, 'MEDIA_INVALID', 'Please upload an image');
    }

    const uploaded = await uploadImage(req.file.buffer, req.file.size);

    const result = await query(
      `INSERT INTO media
        (uploaded_by, cloudinary_public_id, url, bytes, mime_type)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [
        req.user.id,
        uploaded.publicId,
        uploaded.url,
        uploaded.bytes,
        req.file.mimetype,
      ]
    );

    ok(
      res,
      {
        id: result.rows[0].id,
        url: uploaded.url,
        thumbUrl: uploaded.thumbUrl,
        bytes: uploaded.bytes,
      },
      201
    );
  })
);

module.exports = router;
