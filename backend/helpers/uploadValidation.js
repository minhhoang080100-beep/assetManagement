import path from 'path';

const TYPES = {
  '.jpg': { mime: 'image/jpeg', matches: (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  '.jpeg': { mime: 'image/jpeg', matches: (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  '.png': { mime: 'image/png', matches: (b) => b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  '.gif': { mime: 'image/gif', matches: (b) => b.length >= 6 && ['GIF87a', 'GIF89a'].includes(b.subarray(0, 6).toString('ascii')) },
  '.webp': { mime: 'image/webp', matches: (b) => b.length >= 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP' },
  '.pdf': { mime: 'application/pdf', matches: (b) => b.length >= 5 && b.subarray(0, 5).toString('ascii') === '%PDF-' },
};

export const ALLOWED_UPLOAD_EXTENSIONS = new Set(Object.keys(TYPES));
export const ALLOWED_UPLOAD_MIME_TYPES = new Set(Object.values(TYPES).map((entry) => entry.mime));

export function validateUploadContent(file) {
  const extension = path.extname(file?.originalname || '').toLowerCase();
  const expected = TYPES[extension];
  if (!expected || file?.mimetype !== expected.mime || !Buffer.isBuffer(file?.buffer) || !expected.matches(file.buffer)) {
    const error = new Error('Nội dung file không khớp định dạng ảnh/PDF được cho phép.');
    error.statusCode = 400;
    error.expose = true;
    throw error;
  }
  return { extension, contentType: expected.mime };
}
