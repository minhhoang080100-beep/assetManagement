import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareConditionDrafts } from './importConditionDrafts.js';

const row = { equipmentId: '111111111111111111111111', name: 'Bàn mẫu', code: 'TEST-001', department: 'Cửa Lò - Phòng mẫu',
  site: 'CL', previousPercent: 80, suggestedPercent: 70, basis: 'individual', sourceRef: 'CL!2',
  sourcePercent: 0, source2026Ref: 'CL!T2', note: '', needsReview: true };
const plan = (...records) => ({ period: 2026, sources: [{ name: 'sổ thử', digest: 'a'.repeat(64) }], records, exceptions: [] });

test('draft retains a written zero and subtracts ten percentage points once from last year', () => {
  const updated = prepareConditionDrafts(plan(row));
  assert.equal(updated.docs[0].sourcePercent, 0);
  assert.equal(updated.docs[0].suggestedPercent, 70);
  assert.throws(() => prepareConditionDrafts(plan({ ...row, suggestedPercent: 72 })));
  assert.doesNotThrow(() => prepareConditionDrafts(plan({ ...row, previousPercent: 4, suggestedPercent: 0 })));
});

test('unresolved, held suggestions and new purchases preserve separate meanings', () => {
  const noSource = { ...row, previousPercent: null, sourcePercent: null, source2026Ref: null };
  assert.doesNotThrow(() => prepareConditionDrafts(plan({ ...noSource, basis: 'unresolved', suggestedPercent: null })));
  assert.doesNotThrow(() => prepareConditionDrafts(plan({ ...noSource, basis: 'purchased', suggestedPercent: 100 })));
  const held = prepareConditionDrafts(plan({ ...row, sourcePercent: null, holdSuggestion: true }));
  assert.ok(held.docs[0].holdSuggestion);
  assert.throws(() => prepareConditionDrafts(plan(row, row)));
});
