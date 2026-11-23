import test from 'node:test';
import assert from 'node:assert/strict';
import { updateDisposalRequestSchema, updateRepairSchema } from './schemas.js';

test('repair rejection requires a non-empty reason', () => {
  const missing = updateRepairSchema.safeParse({ status: 'Từ chối' });
  const whitespace = updateRepairSchema.safeParse({ status: 'Từ chối', rejectionReason: '   ' });

  assert.equal(missing.success, false);
  assert.equal(whitespace.success, false);
  assert.equal(updateRepairSchema.safeParse({
    status: 'Từ chối',
    rejectionReason: 'Hồ sơ chưa nêu rõ phương án xử lý.',
  }).success, true);
});

test('non-rejection repair transitions do not require a rejection reason', () => {
  assert.equal(updateRepairSchema.safeParse({ status: 'TGĐ phê duyệt' }).success, true);
});

test('disposal rejection requires a non-empty reason', () => {
  const missing = updateDisposalRequestSchema.safeParse({ status: 'Từ chối' });
  const whitespace = updateDisposalRequestSchema.safeParse({ status: 'Từ chối', rejectionReason: '   ' });

  assert.equal(missing.success, false);
  assert.equal(whitespace.success, false);
  assert.equal(updateDisposalRequestSchema.safeParse({
    status: 'Từ chối',
    rejectionReason: 'Chưa đủ căn cứ để thanh lý.',
  }).success, true);
});

test('non-rejection disposal transitions do not require a rejection reason', () => {
  assert.equal(updateDisposalRequestSchema.safeParse({ status: 'TGĐ phê duyệt' }).success, true);
});
