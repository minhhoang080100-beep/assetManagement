import assert from 'node:assert/strict';
import test from 'node:test';
import { buildAssetProfileUpdate, profileUpdateSchema, verifiedCondition } from './assetProfile.js';
import { createEquipmentSchema } from './schemas.js';
import Equipment from '../models/Equipment.js';

const asset = { code: 'BT.HT-MT.24-012', purchaseYear: 2024 };
const now = new Date('2026-12-09T09:00:00Z');

test('statistics follow the last verified observation per field, including backdated and same-day corrections', () => {
  const event = (observedOn, assessment, key, after, recordedAt = observedOn) =>
    ({ observedOn, assessment, recordedAt, fields: [{ key, after }] });
  const changes = [
    event('2026-12-01', 'VERIFIED', 'qualityGrade', 'Kém phẩm chất', '2026-12-02T12:00:00Z'),
    event('2026-12-10', 'REPORTED', 'qualityGrade', 'Còn tốt'),
    event('2026-12-01', 'VERIFIED', 'qualityGrade', 'Còn tốt', '2026-12-02T08:00:00Z'),
    event('2026-12-03', 'VERIFIED', 'operatingCondition', 'Không sử dụng được'),
    event('2026-11-30', 'VERIFIED', 'qualityGrade', 'Còn tốt', '2026-12-12'),
  ];
  assert.deepEqual(verifiedCondition(changes), { qualityGrade: 'Kém phẩm chất', operatingCondition: 'Không sử dụng được' });
  assert.equal(verifiedCondition([...changes, event('2026-12-11', 'VERIFIED', 'qualityGrade', '')]).qualityGrade, 'Chưa đánh giá');
  assert.deepEqual(verifiedCondition(), {});
});
const save = (existing, changes) => buildAssetProfileUpdate(existing, profileUpdateSchema.parse({
  typeCode: 'MT', expectedRevision: 0, assessment: 'VERIFIED', source: 'Phiếu đối chiếu', observedOn: '2026-12-09', ...changes,
}), 'fixture', now);

test('equipment form preserves unknowns, type-specific values and old purchase evidence', () => {
  const entry = new Equipment(createEquipmentSchema.parse({ name: 'Bàn', department: 'Văn phòng' }));
  assert.equal(entry.price, null);
  assert.equal(entry.condition, null);
  assert.equal(entry.status, null);
  assert.equal(entry.purchaseYear, undefined);
  const update = save(asset, { values: { ram: '16 GB', purchaseYear: '', price: '0' } });
  assert.equal(update.$set.price, 0);
  assert.equal(update.$set.purchaseYear, null);
  assert.equal(update.$set['assetProfile.values.ram'], '16 GB');
  assert.deepEqual(update.$push['assetProfile.changes'].fields[1], { key: 'purchaseYear', before: '2024', after: '' });
  assert.throws(() => save(asset, { typeCode: 'NT', values: { ram: '8 GB' } }), /không thuộc loại/);
  assert.throws(() => save(asset, { observedOn: '2026-12-10', values: { ram: '8 GB' } }), /tương lai/);
});

test('QR verification requires the actual code, location and verified evidence', () => {
  const body = { values: { tagLocation: 'BT / Hội trường' }, tagStatus: 'VERIFIED', scannedCode: 'https://example.test/equipment/' + asset.code };
  assert.equal(save(asset, body).$set['assetProfile.tagStatus'], 'VERIFIED');
  const imported = { ...asset, importedCode: 'Sổ cũ / 1' };
  assert.equal(save(imported, { ...body, scannedCode: 'https://example.test/equipment/' + encodeURIComponent('SỔ CŨ / 1') })
    .$set['assetProfile.tagStatus'], 'VERIFIED');
  for (const patch of [{ scannedCode: 'WRONG' }, { values: {} }, { assessment: 'REPORTED' }]) {
    assert.throws(() => save(asset, { ...body, ...patch }), /đối chiếu đúng mã/);
  }
  assert.throws(() => save(asset, { values: body.values }), /đối chiếu mã tem/);
});

test('old type-specific facts remain in history after a reclassification', () => {
  const stored = { ...asset, assetProfile: { typeCode: 'MT', revision: 2, values: { cpu: 'i5', serial: '123' } } };
  assert.throws(() => save(stored, { values: { cpu: 'i7' } }), { statusCode: 409 });
  const update = save(stored, { expectedRevision: 2, typeCode: 'NT', values: { color: 'Đỏ' } });
  assert.equal(update.$set['assetProfile.values.cpu'], null);
  assert.deepEqual(update.$push['assetProfile.changes'].fields.find(f => f.key === 'cpu'), { key: 'cpu', before: 'i5', after: '' });
  assert.equal(update.$set['assetProfile.values.serial'], undefined);
});

test('recording an older observation preserves the newest equipment specification', () => {
  const stored = { ...asset, assetProfile: { revision: 1, typeCode: 'MT', values: { ram: '16 GB' },
    changes: [{ observedOn: '2026-12-08', fields: [{ key: 'ram', before: '', after: '16 GB' }] }] } };
  const update = save(stored, { expectedRevision: 1, observedOn: '2026-11-01', values: { ram: '8 GB' } });
  assert.equal(update.$set['assetProfile.values.ram'], undefined);
  assert.deepEqual(update.$push['assetProfile.changes'].fields, [{ key: 'ram', before: '', after: '8 GB' }]);
});
