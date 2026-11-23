import test from 'node:test';
import assert from 'node:assert/strict';
import { validateUploadContent } from './uploadValidation.js';

const file = (originalname, mimetype, bytes) => ({ originalname, mimetype, buffer: Buffer.from(bytes) });

test('upload validation accepts matching image and PDF signatures', () => {
  assert.equal(validateUploadContent(file('scan.pdf', 'application/pdf', '%PDF-1.7')).extension, '.pdf');
  assert.equal(validateUploadContent(file('photo.jpg', 'image/jpeg', [0xff, 0xd8, 0xff, 0x01])).extension, '.jpg');
  assert.equal(validateUploadContent(file('image.png', 'image/png', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])).extension, '.png');
  assert.equal(validateUploadContent(file('image.webp', 'image/webp', 'RIFFxxxxWEBP')).extension, '.webp');
});

test('upload validation rejects spoofed extensions and MIME types', () => {
  assert.throws(() => validateUploadContent(file('malware.pdf', 'application/pdf', '<script>')));
  assert.throws(() => validateUploadContent(file('photo.jpg', 'image/png', [0xff, 0xd8, 0xff])));
  assert.throws(() => validateUploadContent(file('payload.exe', 'application/pdf', '%PDF-1.7')));
});
