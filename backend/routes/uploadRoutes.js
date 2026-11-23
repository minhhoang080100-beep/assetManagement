import { Router } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { Readable } from 'stream';
import mongoose from 'mongoose';
import { authMiddleware } from '../middleware/auth.js';
import { uploadRateLimit } from '../middleware/rateLimit.js';
import AttachmentUpload from '../models/AttachmentUpload.js';
import { isHcth } from '../helpers/accessControl.js';
import { resolveUploadDirectory } from '../helpers/uploadStorage.js';
import {
  ALLOWED_UPLOAD_EXTENSIONS,
  ALLOWED_UPLOAD_MIME_TYPES,
  validateUploadContent,
} from '../helpers/uploadValidation.js';

const router = Router();
const uploadDir = resolveUploadDirectory(process.env);
const storageMode = String(process.env.UPLOAD_STORAGE || 'disk').trim().toLowerCase();

if (storageMode === 'disk') fs.mkdirSync(uploadDir, { recursive: true });

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_UPLOAD_MIME_TYPES.has(file.mimetype) || !ALLOWED_UPLOAD_EXTENSIONS.has(ext)) {
      return cb(new Error('Chỉ cho phép tải lên ảnh hoặc PDF, dung lượng tối đa 5MB.'));
    }
    return cb(null, true);
  },
});

async function saveToGridFs(filename, file, contentType, username) {
  if (!mongoose.connection.db) {
    const error = new Error('Kho tài liệu chưa sẵn sàng.');
    error.statusCode = 503;
    error.expose = true;
    throw error;
  }
  const bucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'attachments' });
  return new Promise((resolve, reject) => {
    const target = bucket.openUploadStream(filename, {
      metadata: {
        contentType,
        originalName: path.basename(file.originalname),
        uploadedBy: username,
      },
    });
    target.on('finish', () => resolve(target.id));
    target.on('error', reject);
    Readable.from(file.buffer).pipe(target);
  });
}

// POST /api/upload
router.post('/', authMiddleware, uploadRateLimit, (req, res, next) => {
  upload.single('file')(req, res, (error) => {
    if (error) return res.status(400).json({ message: error.message });
    return next();
  });
}, async (req, res, next) => {
  if (!req.file) return res.status(400).json({ message: 'Không có file được tải lên' });
  try {
    const { extension, contentType } = validateUploadContent(req.file);
    const filename = `${Date.now()}-${crypto.randomUUID()}${extension}`;
    const attachmentPath = `/uploads/${filename}`;
    let storageId;
    try {
      if (storageMode === 'gridfs') {
        storageId = await saveToGridFs(filename, req.file, contentType, req.user.username);
      } else {
        await fs.promises.writeFile(path.join(uploadDir, filename), req.file.buffer, { flag: 'wx' });
      }
      await AttachmentUpload.create({
        _id: filename,
        path: attachmentPath,
        uploadedBy: req.user.username,
        uploadedById: req.user.id,
        uploadedRole: req.user.role,
        uploadedDepartment: req.user.department,
        uploadedAsHcth: isHcth(req.user),
        storageMode,
        ...(storageId ? { storageId } : {}),
        originalName: path.basename(req.file.originalname),
        contentType,
        size: req.file.size,
      });
    } catch (error) {
      if (storageMode === 'gridfs' && storageId && mongoose.connection.db) {
        const bucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'attachments' });
        await bucket.delete(storageId).catch(() => undefined);
      } else if (storageMode === 'disk') {
        await fs.promises.unlink(path.join(uploadDir, filename)).catch(() => undefined);
      }
      throw error;
    }
    return res.json({ url: attachmentPath });
  } catch (error) {
    return next(error);
  }
});

export default router;
