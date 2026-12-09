import assert from 'node:assert/strict';
import test from 'node:test';
import { FLAT_DEPARTMENTS } from './departments.js';
import { allocateDepartmentEquipmentBatch } from './equipmentCodes.js';
import { getRegisteredEquipmentCodePrefix } from './equipmentCodePrefix.js';

test('every registered department has its own equipment prefix', () => {
  const prefixes = FLAT_DEPARTMENTS.map(getRegisteredEquipmentCodePrefix);
  for (const prefix of prefixes) assert.match(prefix, /^CNT-TB-[A-Z0-9]+-[A-Z0-9]+$/);
  assert.equal(new Set(prefixes).size, FLAT_DEPARTMENTS.length);
  assert.equal(getRegisteredEquipmentCodePrefix('Cửa Lò - Phòng Kỹ thuật'), 'CNT-TB-CL-KTH');
  assert.equal(getRegisteredEquipmentCodePrefix('Bến Thủy - Phòng Kỹ thuật'), 'CNT-TB-BT-KTH');
  assert.equal(getRegisteredEquipmentCodePrefix('Văn phòng Cảng - Phòng Tổ chức Cán bộ - Lao động'), 'CNT-TB-VPC-TCCB');
});

test('department labels and known aliases resolve without inventing a code for unknown combinations', () => {
  assert.equal(getRegisteredEquipmentCodePrefix('   cửa LÒ  -  PHÒNG   kỹ THUẬT '.normalize('NFD')), 'CNT-TB-CL-KTH');
  assert.equal(getRegisteredEquipmentCodePrefix('Văn phòng Cảng - Phòng KHKD'), 'CNT-TB-VPC-KHKD');
  assert.equal(getRegisteredEquipmentCodePrefix('Cửa Lò - Phòng KHKD'), undefined);
  assert.equal(getRegisteredEquipmentCodePrefix('Bến Thủy'), undefined);
});

test('allocating a number requires a positive batch size and a transaction', async () => {
  await assert.rejects(allocateDepartmentEquipmentBatch('Bến Thủy - Hội trường', 0), /số nguyên dương/);
  await assert.rejects(allocateDepartmentEquipmentBatch('Bến Thủy - Hội trường', 1), /cùng giao dịch/);
});
