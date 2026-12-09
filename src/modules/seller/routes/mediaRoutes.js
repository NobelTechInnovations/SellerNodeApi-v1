// Seller uploads — mounted at /v1/seller/media.
// Used by: seller-panel app/utils/uploadImage.js (product photos, variant photos, brand documents).
// The browser sends the file here; the server stores it where MEDIA_STORAGE says
// (packages/events/src/storage) and answers its public URL. No storage keys reach the browser.
import express from 'express';
import multer from 'multer';
import { mediaKey } from '@oykloom/events/storage';
import auth from '../../../middleware/auth.js';
import { media } from '../../../utils/s3Service.js';

export const MAX_BYTES = 5 * 1024 * 1024;
const HOURLY_LIMIT = 300; // files per seller per hour (uploads may sit on this server's disk)

// What each folder accepts. A document may be a PDF or a photo of the paper.
const FOLDERS = {
    products: ['jpg', 'png', 'webp'],
    variations: ['jpg', 'png', 'webp'],
    documents: ['pdf', 'jpg', 'png'],
};
const CONTENT_TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf' };
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** The real type from the file's first bytes: the name and the browser's type can't be trusted. */
export function sniffType(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
    if (buf.subarray(0, 8).equals(PNG)) return 'png';
    if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
    if (buf.toString('latin1', 0, 5) === '%PDF-') return 'pdf';
    return null;
}

// Uploads per seller in the current hour (one seller-service instance, so memory is enough).
const counts = new Map();
function overLimit(sellerId) {
    const hour = Math.floor(Date.now() / 3600000);
    const key = `${sellerId}:${hour}`;
    const n = (counts.get(key) || 0) + 1;
    counts.set(key, n);
    if (counts.size > 5000) {
        for (const k of counts.keys()) if (!k.endsWith(`:${hour}`)) counts.delete(k);
    }
    return n > HOURLY_LIMIT;
}

const fail = (res, status, message) => res.status(status).json({ success: false, message });

const receive = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_BYTES, files: 1, fields: 5 } }).single('file');

const router = express.Router();

router.post('/', auth, (req, res, next) => {
    receive(req, res, (err) => {
        if (!err) return next();
        if (err.code === 'LIMIT_FILE_SIZE') return fail(res, 413, 'Files must be 5 MB or smaller');
        if (err instanceof multer.MulterError) return fail(res, 400, 'Send one file at a time');
        return next(err);
    });
}, async (req, res) => {
    const folder = String(req.query.folder || req.body?.folder || 'products');
    const allowed = FOLDERS[folder];
    if (!allowed) return fail(res, 400, 'Unknown upload folder');
    if (!req.file?.buffer?.length) return fail(res, 400, 'Choose a file');

    const type = sniffType(req.file.buffer);
    if (!type || !allowed.includes(type)) {
        return fail(res, 400, folder === 'documents' ? 'Use a PDF, JPG or PNG file' : 'Use a JPG, PNG or WebP photo');
    }
    if (overLimit(String(req.user._id))) {
        return fail(res, 429, 'Too many uploads in the last hour. Please try again later');
    }

    try {
        // The stored name never comes from the seller: a random name with the checked type's extension.
        const { url, key } = await media.put({ key: mediaKey(folder, `file.${type}`), body: req.file.buffer, contentType: CONTENT_TYPES[type] });
        return res.status(201).json({ success: true, url, key });
    } catch (error) {
        console.error('[media] upload could not be stored:', error.message);
        return fail(res, 502, 'The file could not be saved. Please try again');
    }
});

export default router;
