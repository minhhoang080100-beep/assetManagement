import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import { resolveUploadDirectory } from '../helpers/uploadStorage.js';
import { canAccessStoredAttachment } from '../helpers/attachmentAccess.js';

const router = Router();
const uploadDir = resolveUploadDirectory(process.env);
const storageMode = String(process.env.UPLOAD_STORAGE || 'disk').trim().toLowerCase();

function setPrivateAttachmentHeaders(res, contentType) {
  if (contentType) res.type(contentType);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Disposition', 'inline');
}

router.get('/:filename', async (req, res, next) => {
  try {
    if (!await canAccessStoredAttachment(req.user, req.params.filename)) {
      // Use 404 so callers cannot distinguish a missing file from a file that
      // belongs to another department or workflow entity.
      return res.status(404).json({ message: 'Không tìm thấy tài liệu đính kèm.' });
    }
    if (storageMode === 'gridfs') {
      if (!mongoose.connection.db) return res.status(503).json({ message: 'Kho tài liệu chưa sẵn sàng.' });
      const bucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'attachments' });
      const [file] = await bucket.find({ filename: req.params.filename }).sort({ uploadDate: -1 }).limit(1).toArray();
      if (!file) return res.status(404).json({ message: 'Không tìm thấy tài liệu đính kèm.' });
      setPrivateAttachmentHeaders(res, file.metadata?.contentType);
      const stream = bucket.openDownloadStream(file._id);
      stream.on('error', next);
      return stream.pipe(res);
    }

    const absolutePath = path.join(uploadDir, req.params.filename);
    if (!fs.existsSync(absolutePath)) return res.status(404).json({ message: 'Không tìm thấy tài liệu đính kèm.' });
    setPrivateAttachmentHeaders(res);
    return res.sendFile(absolutePath);
  } catch (error) {
    return next(error);
  }
});

export default router;
