import { S3Client, PutObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import dotenv from 'dotenv';
import { createMediaStore, mediaKey } from '@oykloom/events/storage';

dotenv.config();

/**
 * Uploaded images go wherever MEDIA_STORAGE says: s3 (AWS or any S3-compatible
 * store), azure (Blob) or local disk. See packages/events/src/storage.
 */
export const media = createMediaStore({ S3Client, PutObjectCommand, DeleteObjectCommand });

/** Stores one in-memory file (multer memoryStorage) and returns its public URL. */
export const uploadToS3 = async (file, folder = 'products') => {
  try {
    const { url } = await media.put({ key: mediaKey(folder, file.originalname), body: file.buffer, contentType: file.mimetype });
    return url;
  } catch (error) {
    throw new Error(`Failed to store the file: ${error.message}`);
  }
};

export default media;
