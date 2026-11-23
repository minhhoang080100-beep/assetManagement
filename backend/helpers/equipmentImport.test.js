import test from 'node:test';
import assert from 'node:assert/strict';
import {
  findDuplicateEquipmentCodes,
  normalizeEquipmentCode,
  summarizeCodeConflicts,
} from './equipmentImport.js';

test('equipment import normalizes case, width and surrounding whitespace', () => {
  assert.equal(normalizeEquipmentCode('  VPC.HC-TB.26-001  '), 'vpc.hc-tb.26-001');
  assert.equal(normalizeEquipmentCode('ＶＰＣ-001'), 'vpc-001');
});

test('equipment import reports every duplicate group before writing', () => {
  const groups = findDuplicateEquipmentCodes([
    { code: 'VPC-001' },
    { code: ' vpc-001 ' },
    { code: 'CL-002' },
    { code: 'CL-002' },
    { code: 'BT-003' },
  ]);
  assert.equal(groups.length, 2);
  assert.deepEqual(summarizeCodeConflicts(groups), ['VPC-001 / vpc-001', 'CL-002']);
});
