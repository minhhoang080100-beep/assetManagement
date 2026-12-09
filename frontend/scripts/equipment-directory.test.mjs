import assert from 'node:assert/strict';
import test from 'node:test';
import { assetMatchesText, profileGaps } from '../src/lib/equipmentDirectory.ts';

test('directory uses the actual equipment type, old photos and observed location', () => {
  const fields = { commonFields: { manufacturer: 'Hãng', model: 'Model', serial: 'Số máy' },
    fieldsByType: { NT: { material: 'Chất liệu', color: 'Màu sắc' }, MT: { cpu: 'CPU', ram: 'RAM' }, MI: { toner: 'Loại mực' } } };
  const chair = { code: 'CNT-TB-BT-HT-001', legacyCode: 'BT.HT-NT.24-001', department: 'Bến Thủy', name: 'Ghế',
    images: ['/uploads/chair.png'], assetProfile: { values: { material: 'Gỗ', tagLocation: 'Phòng họp' } } };
  assert.deepEqual(profileGaps(chair, fields), { photo: false, location: false, condition: true, technical: ['Màu sắc'] });
  assert.ok(assetMatchesText(chair, 'bt.ht-nt.24'));
  const computer = { ...chair, images: [], assetProfile: { typeCode: 'MT', photos: ['new.png'],
    values: { cpu: 'Intel', ram: '16 GB', observedLocation: '  ', conditionNote: 'Đang dùng' } } };
  assert.deepEqual(profileGaps(computer, fields), { photo: false, location: true, condition: false, technical: ['Hãng', 'Model', 'Số máy'] });
  const printer = { ...computer, assetProfile: { typeCode: 'MI', values: { toner: 'ABC', manufacturer: 'Canon', model: 'MF', serial: '  ' } } };
  assert.deepEqual(profileGaps(printer, fields).technical, ['Số máy']);
  printer.assetProfile.values.serial = 'A001';
  assert.deepEqual(profileGaps(printer, fields).technical, []);
  assert.ok(assetMatchesText(printer, 'canon'));
});
