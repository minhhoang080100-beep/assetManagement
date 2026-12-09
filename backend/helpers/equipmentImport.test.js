import test from 'node:test';
import assert from 'node:assert/strict';
import Equipment from '../models/Equipment.js';
import { bulkEquipmentSchema } from './schemas.js';
import {
  findDuplicateEquipmentCodes,
  equipmentImportRowIds,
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

test('bulk catalog blanks survive model construction while measured zero remains numeric', async () => {
  const base = { name: 'Máy in', department: 'Văn phòng' };
  const fields = ['status', 'condition', 'price', 'purchaseYear'];
  const rows = bulkEquipmentSchema.parse([
    { ...base, code: 'A' },
    { ...base, code: 'B', status: null, condition: ' ', price: null, purchaseYear: '' },
    { ...base, code: 'C', status: 'Kém phẩm chất', condition: '0', price: 0, purchaseYear: '2024' },
  ]).map(record => new Equipment(record));
  for (const row of rows) await row.validate();
  for (const item of rows.slice(0, 2)) {
    for (const key of fields) assert.equal(item[key], null);
  }
  assert.deepEqual(fields.map(field => rows[2][field]), ['Kém phẩm chất', 0, 0, 2024]);
  for (const invalid of [{ name: '' }, { department: ' ' },
    { price: false }, { price: '5 triệu' }, { condition: 101 }, { condition: true },
    { purchaseYear: 2023.5 }, { status: 'Thanh lý' }, { status: 'Đang sửa chữa' }]) {
    assert.equal(bulkEquipmentSchema.safeParse([{ ...base, code: 'D', ...invalid }]).success, false);
  }
});

test('import rows remain identifiable across retries, including equipment without source codes', () => {
  const one = equipmentImportRowIds([{ code: ' Ａ-1 ' }, {}, {}], 'first');
  const two = equipmentImportRowIds([{}, { code: 'a-1' }, { code: '' }], 'first');
  assert.deepEqual(one, [two[1], two[0], two[2]]);
  assert.equal(new Set(one).size, 3);
  assert.notDeepEqual(equipmentImportRowIds([{}], 'second'), [one[1]]);
  assert.throws(() => equipmentImportRowIds([{}]), /importId/);
});
