import test from 'node:test';
import assert from 'node:assert/strict';
import { getDepartmentSite, readAssetSite, siteIds, siteNames } from '../src/lib/assetSites.ts';

test('four sites stay in requested order and accept workbook VP and catalogue VPC', () => {
  assert.deepEqual(siteIds.map(id => siteNames[id]), ['A7', 'Văn phòng cảng', 'Bến Thủy', 'Cửa Lò']);
  for (const id of siteIds) assert.equal(readAssetSite(id.toLowerCase()), id);
  assert.equal(readAssetSite(' VP '), 'VPC');
  assert.equal(readAssetSite(' Văn phòng Cảng '.normalize('NFD')), 'VPC');
  assert.equal(readAssetSite('kho chưa xác định'), null);
  assert.equal(readAssetSite(null), null);
});

test('uses the current department prefix and preserves internal room-name separators', () => {
  assert.equal(getDepartmentSite('A7 - Phòng 01'), 'A7');
  assert.equal(getDepartmentSite('Văn phòng Cảng - Phòng Tổ chức Cán bộ - Lao động'), 'VPC');
  assert.equal(getDepartmentSite('Bến Thủy - Phòng tiếp nhận từ Cửa Lò'), 'BT');
  assert.equal(getDepartmentSite(' Cửa  Lò – Trạm cân 1 và 2 '), 'CL');
  assert.equal(getDepartmentSite('Cửa Lò'), 'CL');
  assert.equal(getDepartmentSite('A70 - Phòng 01'), null);
  assert.equal(getDepartmentSite('Kho - Bến Thủy'), null);
  assert.equal(getDepartmentSite(''), null);
  assert.equal(getDepartmentSite(undefined), null);
});
