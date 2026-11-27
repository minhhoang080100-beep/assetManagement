import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertBusinessDayOrder,
  getIctYear,
  isWithinCompletionSla,
  parseNonFutureWorkflowDate,
  parseWarrantyDate,
} from './workflowDates.js';

test('paper dates follow the Vietnam calendar across midnight, including a three-day notice', () => {
  const approval = new Date('2026-11-25T16:59:59Z');
  assert.doesNotThrow(() => assertBusinessDayOrder('2026-11-25', approval, 'order'));
  assert.throws(() => assertBusinessDayOrder('2026-11-24', approval, 'order'), /order/);
  assert.doesNotThrow(() => assertBusinessDayOrder('2026-11-28', approval, 'notice', 3));
  assert.throws(() => assertBusinessDayOrder('2026-11-28', new Date('2026-11-25T17:00:00Z'), 'notice', 3), /notice/);
  assert.throws(() => parseNonFutureWorkflowDate('2026-02-30', 'Ngày'), /không hợp lệ/);
  assert.equal(getIctYear(new Date('2025-12-31T17:00:00Z')), 2026);
});

test('completion dates may equal now but may not be in the future', () => {
  const now = new Date('2026-10-14T10:00:00.000Z');
  assert.equal(parseNonFutureWorkflowDate(now.toISOString(), 'Ngày hoàn tất', now).toISOString(), now.toISOString());
  assert.throws(
    () => parseNonFutureWorkflowDate('2026-10-14T10:00:00.001Z', 'Ngày hoàn tất', now),
    /không được ở tương lai/,
  );
});

test('date-only and date-input UTC midnight use the start of the Vietnam business day', () => {
  const now = new Date('2026-10-13T18:00:00.000Z');
  assert.equal(
    parseNonFutureWorkflowDate('2026-10-14', 'Ngày hoàn tất', now).toISOString(),
    '2026-10-13T17:00:00.000Z',
  );
  assert.equal(
    parseNonFutureWorkflowDate('2026-10-14T00:00:00.000Z', 'Ngày hoàn tất', now).toISOString(),
    '2026-10-13T17:00:00.000Z',
  );
});

test('warranty may end on handover date but not before it', () => {
  const handoverDate = new Date('2026-10-14T03:00:00.000Z');
  assert.equal(parseWarrantyDate(handoverDate.toISOString(), handoverDate).toISOString(), handoverDate.toISOString());
  assert.throws(
    () => parseWarrantyDate('2026-10-14T02:59:59.999Z', handoverDate),
    /không được trước ngày bàn giao/,
  );
});

test('date-only warranty covers the full Vietnam business day', () => {
  const handoverDate = new Date('2026-10-14T03:00:00.000Z');
  assert.equal(
    parseWarrantyDate('2026-10-14', handoverDate).toISOString(),
    '2026-10-14T16:59:59.999Z',
  );
});

test('SLA calculation never treats a future completion as compliant', () => {
  const updatedAt = new Date('2026-10-14T10:00:00.000Z');
  assert.equal(isWithinCompletionSla(new Date('2026-10-13T10:00:00.000Z'), updatedAt, 2 * 86400000), true);
  assert.equal(isWithinCompletionSla(new Date('2026-10-14T10:00:00.001Z'), updatedAt, 2 * 86400000), false);
  assert.equal(isWithinCompletionSla(new Date('2026-10-11T10:00:00.000Z'), updatedAt, 2 * 86400000), false);
});
