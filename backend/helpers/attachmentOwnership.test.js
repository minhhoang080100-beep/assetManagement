import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canUseRegisteredUpload,
  parseRegisteredAttachmentPath,
} from './attachmentOwnership.js';

const upload = {
  uploadedById: '507f1f77bcf86cd799439011',
  uploadedBy: 'nguyen.van.a',
  uploadedDepartment: 'Phòng Kỹ thuật',
  uploadedAsHcth: false,
};

test('registered attachment path accepts only a single safe generated filename', () => {
  assert.deepEqual(parseRegisteredAttachmentPath('/uploads/1730000-file.pdf'), {
    path: '/uploads/1730000-file.pdf',
    filename: '1730000-file.pdf',
  });
  assert.equal(parseRegisteredAttachmentPath(''), null);
  for (const invalid of [
    'https://example.test/file.pdf',
    '/uploads/../secret.pdf',
    '/uploads/subdir/file.pdf',
    '/uploads/file.pdf?token=1',
  ]) {
    assert.throws(() => parseRegisteredAttachmentPath(invalid), /Tệp đính kèm không hợp lệ/);
  }
});

test('registered upload follows current provenance instead of historical identity', () => {
  // A former uploader who moved department may no longer claim the old path.
  assert.equal(canUseRegisteredUpload({ id: upload.uploadedById, username: 'other', department: 'Khác' }, upload), false);
  // Recreating an account with the old username does not inherit its uploads.
  assert.equal(canUseRegisteredUpload({ id: '507f191e810c19729de860ea', username: upload.uploadedBy, department: 'Khác' }, upload), false);
  assert.equal(canUseRegisteredUpload({ id: '507f191e810c19729de860eb', username: 'colleague', department: 'Phòng Kỹ thuật' }, upload), true);
  assert.equal(canUseRegisteredUpload({ id: '507f191e810c19729de860ec', username: 'outsider', department: 'Phòng Kế toán' }, upload), false);

  // A department attachment must match the target entity, not merely the
  // operator's current unit.
  assert.equal(canUseRegisteredUpload(
    { id: '507f191e810c19729de860eb', username: 'colleague', department: 'Phòng Kỹ thuật' },
    upload,
    { requiredDepartment: 'Phòng Kế toán' },
  ), false);

  const hcthUpload = { ...upload, uploadedAsHcth: true };
  assert.equal(canUseRegisteredUpload({ role: 'USER', username: 'colleague', department: 'Phòng Kỹ thuật' }, hcthUpload), false);
  assert.equal(canUseRegisteredUpload({ role: 'HCTH', username: 'other-hcth', department: 'Phòng Kỹ thuật' }, hcthUpload), true);
  // Promotion to HCTH does not convert an upload created under the old role
  // into an official HCTH document.
  assert.equal(canUseRegisteredUpload(
    { id: upload.uploadedById, role: 'HCTH', username: upload.uploadedBy, department: 'Phòng Kỹ thuật' },
    upload,
    { requireHcthUpload: true },
  ), false);
  assert.equal(canUseRegisteredUpload(
    { role: 'HCTH', username: 'other-hcth', department: 'Phòng Kỹ thuật' },
    hcthUpload,
    { requireHcthUpload: true },
  ), true);
});
