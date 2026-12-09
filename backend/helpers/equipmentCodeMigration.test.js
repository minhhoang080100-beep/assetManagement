import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';
import { buildIsolatedE2eMongoTarget, inspectMongoTarget } from './databaseSafety.js';
import { TRANSACTION_OPTIONS } from './transaction.js';
import {
  applyEquipmentCodePlan, buildEquipmentCodePlan, readEquipmentCodePlan, validateEquipmentCodePlan, verifyEquipmentCodePlan,
} from './equipmentCodeMigration.js';

const cl = 'Cửa Lò - Phòng Kỹ thuật', bt = 'Bến Thủy - Phòng Kỹ thuật';
const row = (n, code, department = cl, more = {}) => ({
  _id: String(n).padStart(24, '0'), code, department, ...more,
});
const plan = (rows, counters = [], custom = []) => buildEquipmentCodePlan(rows, counters, custom);

test('plans per registered department in a stable order, preserving IDs, source labels and legacy equipment type', () => {
  const assets = [
    row(1, 'CL.KTH-MT.24-002', cl, { importedCode: 'Source-12', assetProfile: { values: { serial: 'xyz' } } }),
    row(2, 'CL.KTH-MT.24-001', cl, { assetProfile: { typeCode: 'MI' } }),
    row(3, 'old-desk', bt, { legacyCode: 'old-desk' }),
    row(4, 'CNT-TB-CL-KTH-009', bt), // already transferred to another owner
  ];
  const result = plan(assets);
  assert.deepEqual(result, plan([...assets].reverse()));
  assert.equal(result.catalogCount, 4);
  assert.deepEqual(result.entries.map(e => [e.id, e.oldCode, e.newCode, e.derivedType, e.retainedType]), [
    [assets[2]._id, 'old-desk', 'CNT-TB-BT-KTH-001', null, null],
    [assets[1]._id, assets[1].code, 'CNT-TB-CL-KTH-010', null, 'MI'],
    [assets[0]._id, assets[0].code, 'CNT-TB-CL-KTH-011', 'MT', null],
  ]);
  assert.equal(result.entries[2].importedCode, 'Source-12');
  assert.doesNotThrow(() => validateEquipmentCodePlan(result));
  assert.throws(() => validateEquipmentCodePlan({ ...result, catalogCount: 5 }), /thay đổi/);
});

test('preserves the largest historical number across records, source aliases and counters, including 999 rollover', () => {
  const customDepartment = 'Phòng mới';
  const assets = [row(1, 'X', customDepartment), row(2, 'Old-1', bt, { importedCode: 'CNT-TB-BT-KTH-000999' })];
  const result = plan(assets, [{ key: 'equipment-department:CNT-TB-CL-NEW', seq: 101 }], [
    { department: customDepartment, prefix: 'CNT-TB-CL-NEW' },
  ]);
  assert.deepEqual(result.entries.map(e => e.newCode), ['CNT-TB-BT-KTH-1000', 'CNT-TB-CL-NEW-102']);
  assert.deepEqual(result.reservations, [
    { prefix: 'CNT-TB-BT-KTH', previous: null, last: 1000 }, { prefix: 'CNT-TB-CL-NEW', previous: 101, last: 102 },
  ]);
  assert.equal(plan([row(1, 'CNT-TB-BT-KTH-999', bt)]).entries.length, 0);
});

test('refuses ambiguous current or former identities, unknown owners, damaged counters and unexpected overwrites', () => {
  assert.throws(() => plan([row(1, 'ABC'), row(2, 'xyz', bt, { importedCode: 'ＡＢＣ' })]), /không phân biệt/);
  assert.throws(() => plan([row(1, 'ABC'), row(2, 'xyz', bt, { legacyCode: 'abc' })]), /không phân biệt/);
  assert.throws(() => plan([row(1, 'A', 'Phòng khác')]), /Chưa có mã phòng ban/);
  assert.throws(() => plan([row(1, 'A', cl, { legacyCode: 'oldest' })]), /mã cũ khác/);
  assert.throws(() => plan([row(1, 'A')], [{ key: 'equipment-department:CNT-TB-CL-KTH', seq: -1 }]), /Số thứ tự/);
  assert.throws(() => plan([row(1, 'A')], [{ key: 'equipment-department:CNT-TB-CL-KTH', seq: Number.MAX_SAFE_INTEGER }]), /Số thứ tự/);
});

test('an aborted or repeated migration preserves original tags, signed entries, timestamps and counter state', {
  skip: !process.env.TEST_MONGODB_URI || !inspectMongoTarget(process.env.TEST_MONGODB_URI).isLocal,
}, async () => {
  const testUri = process.env.TEST_MONGODB_URI;
  const { uri, dbName } = buildIsolatedE2eMongoTarget({ testUri });
  const client = new mongoose.mongo.MongoClient(uri);
  let ownsDb = false;
  try {
    await client.connect();
    const db = client.db(dbName), assets = db.collection('equipment'), counters = db.collection('counters');
    assert.equal(await db.listCollections().hasNext(), false);
    await db.createCollection('auditoutboxes');
    ownsDb = true;
    await db.createCollection('release_migrations');
    await assets.createIndex({ code: 1 }, { unique: true });
    await counters.createIndex({ key: 1 }, { unique: true });
    const oldCode = 'CL.KTH-MT.24-001', newCode = 'CNT-TB-CL-KTH-001';
    const original = { _id: new mongoose.Types.ObjectId(), code: oldCode, department: cl,
      assetProfile: null, importedCode: 'A-01', updatedAt: new Date('2024-12-31T10:09:00Z'), history: [{ type: 'Kiểm kê', sourceId: '2024/3' }] };
    await assets.insertOne(original);
    const report = { _id: 'signed', items: [{ equipmentId: original._id, equipmentCode: oldCode }] };
    await db.collection('inventoryaudits').insertOne(report);
    const operator = { actor: 'local-fixture', backupReference: 'local-test' };
    await client.withSession(async session => {
      const transact = work => session.withTransaction(work, TRANSACTION_OPTIONS);
      const manifest = await transact(() => readEquipmentCodePlan(db, session));
      await assert.rejects(transact(async () => {
        await applyEquipmentCodePlan(db, session, manifest, operator);
        throw new Error('rollback fixture');
      }), /rollback fixture/);
      assert.deepEqual(await assets.findOne({ _id: original._id }), original);
      assert.equal(await counters.countDocuments(), 0);
      assert.equal(await db.collection('release_migrations').countDocuments(), 0);
      assert.equal(await db.collection('auditoutboxes').countDocuments(), 0);
      await assets.updateOne({ _id: original._id }, { $set: { department: bt } });
      await assert.rejects(transact(() => applyEquipmentCodePlan(db, session, manifest, operator)), /lập lại bảng/);
      await assets.updateOne({ _id: original._id }, { $set: { department: cl } });
      const applied = await transact(() => applyEquipmentCodePlan(db, session, manifest, operator));
      assert.deepEqual(applied, { applied: 1, alreadyApplied: false });
      assert.deepEqual(await transact(() => applyEquipmentCodePlan(db, session, manifest, operator)), { applied: 0, alreadyApplied: true });
      assert.deepEqual(await transact(() => verifyEquipmentCodePlan(db, session, manifest)), { verified: 1, departments: 1, catalogCount: 1 });
      assert.deepEqual(await assets.findOne({ _id: original._id }), { ...original, code: newCode, legacyCode: oldCode, assetProfile: { typeCode: 'MT' } });
      assert.deepEqual(await db.collection('inventoryaudits').findOne({ _id: 'signed' }), report);
      assert.equal((await counters.findOne({ key: 'equipment-department:CNT-TB-CL-KTH' })).seq, 1);
      assert.equal(await db.collection('auditoutboxes').countDocuments(), 1);
    });
  } finally {
    try { if (ownsDb) await client.db(dbName).dropDatabase(); }
    finally { await client.close(); }
  }
});
