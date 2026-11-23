import assert from 'node:assert/strict';
import test from 'node:test';
import { clearCurrentRejection, recordRejectionTrace } from './rejectionTrace.js';

test('rejection trace preserves immutable history when the current trace is cleared', () => {
  const document = { approvedBy: 'legacy', approvedDate: new Date(0) };
  const rejectedDate = new Date('2026-11-23T03:00:00.000Z');
  recordRejectionTrace(document, {
    reason: '  Thiếu căn cứ.  ',
    rejectedBy: ' director ',
    rejectedDate,
  });
  assert.equal(document.rejectionReason, 'Thiếu căn cứ.');
  assert.equal(document.rejectedBy, 'director');
  assert.equal(document.rejectionHistory.length, 1);
  assert.equal(document.approvedBy, undefined);

  clearCurrentRejection(document);
  assert.equal(document.rejectionReason, undefined);
  assert.equal(document.rejectedBy, undefined);
  assert.deepEqual(document.rejectionHistory[0], {
    reason: 'Thiếu căn cứ.',
    rejectedBy: 'director',
    rejectedDate,
  });
});

test('rejection trace rejects incomplete actor, reason or date', () => {
  assert.throws(() => recordRejectionTrace({}, { reason: '', rejectedBy: 'director' }));
  assert.throws(() => recordRejectionTrace({}, { reason: 'Thiếu', rejectedBy: '' }));
  assert.throws(() => recordRejectionTrace({}, {
    reason: 'Thiếu',
    rejectedBy: 'director',
    rejectedDate: 'not-a-date',
  }));
});
