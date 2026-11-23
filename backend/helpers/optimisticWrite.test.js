import test from 'node:test';
import assert from 'node:assert/strict';
import { concurrentWriteMessage, snapshotVersionFilter } from './optimisticWrite.js';

test('snapshot CAS uses the exact updatedAt value that was read', () => {
  const updatedAt = new Date('2026-11-23T04:00:00.000Z');
  const filter = snapshotVersionFilter({ updatedAt });
  assert.deepEqual(filter, { updatedAt });
  assert.equal(filter.updatedAt, updatedAt);
});

test('legacy rows without updatedAt still receive an explicit CAS predicate', () => {
  const legacyFilter = {
    $or: [
      { updatedAt: { $exists: false } },
      { updatedAt: null },
    ],
  };
  assert.deepEqual(snapshotVersionFilter({}), legacyFilter);
  assert.deepEqual(snapshotVersionFilter({ updatedAt: null }), legacyFilter);
  assert.deepEqual(snapshotVersionFilter({ updatedAt: 'not-a-date' }), legacyFilter);
  assert.match(concurrentWriteMessage('Kế hoạch'), /tải lại/);
});
