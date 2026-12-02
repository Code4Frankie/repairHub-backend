import 'dotenv/config';
import cloudinaryPackage from 'cloudinary';
import { AppError } from '../utils/respond.js';

// cloudinary is a CommonJS package: import the default and take v2 out of it
const cloudinary = cloudinaryPackage.v2;

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

async function uploadImage(buffer, bytes) {
  if (
    !process.env.CLOUDINARY_CLOUD_NAME ||
    !process.env.CLOUDINARY_API_KEY ||
    !process.env.CLOUDINARY_API_SECRET
  ) {
    throw new AppError(502, 'UPSTREAM_ERROR', 'Cloud storage is not configured');
  }

  try {
    const result = await new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        {
          folder: 'repairhub/media',
          resource_type: 'image',
        },
        (error, uploadedFile) => {
          if (error) return reject(error);
          resolve(uploadedFile);
        }
      );

      stream.end(buffer);
    });

    const thumbUrl = cloudinary.url(result.public_id, {
      secure: true,
      width: 300,
      height: 300,
      crop: 'fill',
      quality: 'auto',
      fetch_format: 'auto',
    });

    return {
      publicId: result.public_id,
      url: result.secure_url,
      thumbUrl,
      bytes,
    };
  } catch (error) {
    console.error('Cloudinary upload failed:', error.message);
    throw new AppError(502, 'UPSTREAM_ERROR', 'Unable to upload image');
  }
}

async function uploadVerificationDocument(buffer, mimeType) {
  try {
    const base64 = buffer.toString('base64');
    const dataUri = `data:${mimeType};base64,${base64}`;

    const uploaded = await cloudinary.uploader.upload(dataUri, {
      folder: 'repairhub/verification',
      resource_type: 'auto',
      type: 'authenticated',
    });

    return {
      publicId: uploaded.public_id,
    };
  } catch (error) {
    console.error('Verification document upload failed:', error.message);

    throw new AppError(
      502,
      'UPSTREAM_ERROR',
      'Unable to securely upload verification document'
    );
  }
}

export { uploadImage, uploadVerificationDocument };