import multer from 'multer';
import { guardedUpload } from '@oykloom/events/guard';
import { media } from '../utils/s3Service.js';

// Define allowed file types
const allowedMimeTypes = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

// File filter function
const fileFilter = (req, file, cb) => {
    if (allowedMimeTypes.includes(file.mimetype)) {
        cb(null, true);
    } else {
        cb(new Error('Invalid file type. Only JPEG, PNG, GIF and WEBP images are allowed.'), false);
    }
};

const upload = guardedUpload(multer({
    // MEDIA_STORAGE decides where files go (s3 / azure / local); req.file(s) keep .key and .location (public URL)
    storage: media.multerStorage({ prefix: (req) => req.uploadType || 'uploads' }),
    fileFilter: fileFilter,
    limits: {
        fileSize: 5 * 1024 * 1024, // 5MB limit
        files: 6 // Maximum 6 files (1 thumbnail + 5 gallery images)
    }
}));

// Error handling middleware
const handleUploadError = (err, req, res, next) => {
    if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
            return res.status(400).json({
                success: false,
                message: 'File size too large. Maximum size is 5MB',
                error: err.message
            });
        }
        if (err.code === 'LIMIT_FILE_COUNT') {
            return res.status(400).json({
                success: false,
                message: 'Too many files. Maximum 6 files allowed',
                error: err.message
            });
        }
        console.log(err);
        return res.status(400).json({
            success: false,
            message: 'File upload error',
            error: err.message
        });
    }
    if (err) {
        return res.status(400).json({
            success: false,
            message: err.message || 'File upload error',
            error: err
        });
    }
    next();
};

export { upload, handleUploadError };
