import multer from 'multer';
import { AppError } from '../utils/respond.js';

const imageTypes = ['image/jpeg', 'image/png', 'image/webp'];
const documentTypes = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
];

const storage = multer.memoryStorage();

const upload = multer({
  storage,
  limits: {
    fileSize: 5 * 1024 * 1024,
  },
  fileFilter: (req, file, cb) => {
    const allowedTypes = req.path.includes('verification-documents')
      ? documentTypes
      : imageTypes;

    if (!allowedTypes.includes(file.mimetype)) {
      return cb(
        new AppError(400, 'MEDIA_INVALID', 'Unsupported file type')
      );
    }

    cb(null, true);
  },
});

export default upload;