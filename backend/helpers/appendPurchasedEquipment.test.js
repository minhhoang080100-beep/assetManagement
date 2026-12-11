import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import mongoose from 'mongoose';
import AuditLog from '../models/AuditLog.js';
import Counter from '../models/Counter.js';
import Equipment from '../models/Equipment.js';
import EquipmentDepartment from '../models/EquipmentDepartment.js';
import { appendPurchasedEquipment } from './appendPurchasedEquipment.js';

const dataset = {
  period: 2026, sourceId: 'office-purchases-2026', sourceDigest: 'a'.repeat(64),
};
const item = {
  sourceKey: 'fixture:1', importedCode: 'fixture-1', name: 'Thiết bị thử', specs: 'Thông số thử',
  unit: 'Bến Thủy', department: 'Bến Thủy - Phòng Kỹ thuật', typeCode: 'TB', sourceRef: 'Dòng thử 1',
};
const run = items => appendPurchasedEquipment({dataset: {...dataset, items}});

test('invalid purchase units, official labels and duplicated source positions never start a transaction', async t => {
  const start = t.mock.method(mongoose, 'startSession', () => { throw new Error('unexpected database access'); });
  for (const change of [{importedCode: 'CNT-TB-T-X-001'}, {unit: 'Không có'}, {department: 'Cửa Lò - A'},
    {typeCode: 'unknown'}, {sourceKey: ''}]) {
    await assert.rejects(run([{...item, ...change}]));
  }
  await assert.rejects(run([item, {...item, importedCode: 'different'}]), /Duplicate/);
  await assert.rejects(run([item, {...item, sourceKey: 'different', importedCode: 'FIXTURE-1'}]), /Duplicate/);
  assert.equal(start.mock.callCount(), 0);
});

const testUri = process.env.PURCHASE_APPEND_TEST_URI;
test('real replica: concurrent retries, overlapping scopes, source conflicts and untouched prior equipment',
  {skip: !testUri, timeout: 60000}, async t => {
    const endpoint = new URL(testUri);
    assert.equal(endpoint.protocol, 'mongodb:');
    assert(['localhost','127.0.0.1','[::1]'].includes(endpoint.hostname));
    assert(!endpoint.host.includes(','));
    const dbName = 'qlts_purchase_append_test_' + randomUUID().replaceAll('-', '');
    await mongoose.connect(testUri, {dbName, autoCreate: false, autoIndex: false});
    const db = mongoose.connection.db;
    assert.equal(db.databaseName, dbName);
    t.after(async () => {
      try { await db.dropDatabase(); }
      finally { await mongoose.disconnect(); }
    });
    assert.equal((await db.listCollections().toArray()).length, 0);
    for (const model of [Equipment, EquipmentDepartment, Counter, AuditLog]) {
      await model.createCollection();
      await model.createIndexes();
    }
    const journal = await db.createCollection('release_migrations');
    const original = await Equipment.create({name: 'Có sẵn', code: 'CNT-TB-BT-KTH-104', legacyCode: 'prior-tag', department: item.department});
    const originalBytes = () => db.collection('equipment').findOne({_id: original._id}, {raw: true});
    const before = await originalBytes();
    const second = {...item, sourceKey: 'fixture:2', importedCode: 'fixture-2', specs: null, sourceRef: 'Dòng thử 2',
      department: 'Bến Thủy - Phòng thử riêng', abbreviation: 'TST'};
    const concurrent = await Promise.all([run([item]), run([item])]);
    assert.deepEqual(concurrent.map(r => r.issued).sort(), [0,1]);
    const overlap = await run([item, second]);
    assert.equal(overlap.issued, 1);
    assert.equal(overlap.existing, 1);
    const repeated = await run([second, item]);
    assert.equal(repeated.alreadyApplied, true);
    assert.equal(repeated.receiptId, overlap.receiptId);
    assert.equal(repeated.issued, 0);
    assert.equal(repeated.existing, 2);
    const firstAsset = await Equipment.findOne({importedCode: item.importedCode}).lean();
    assert.equal(firstAsset.code, 'CNT-TB-BT-KTH-105');
    assert.equal(firstAsset.history[0].sourceId, item.sourceKey);
    assert.equal(firstAsset.specs, 'Theo kế hoạch: ' + item.specs);
    assert.equal(firstAsset.purchaseYear, 2026);
    assert.equal(firstAsset.price, null);
    assert.equal(firstAsset.status, null);
    assert.equal(firstAsset.condition, null);
    const secondAsset = await Equipment.findOne({importedCode: second.importedCode}).lean();
    assert.equal(secondAsset.code, 'CNT-TB-BT-TST-001');
    assert.equal(secondAsset.specs, undefined);
    const fresh = {...item, sourceKey: 'fixture:3', importedCode: 'fixture-3'};
    await assert.rejects(run([fresh, {...item, name: 'Khác'}]), /facts differ/);
    await assert.rejects(run([{...fresh, importedCode: 'PRIOR-TAG'}]), /occupied/);
    await assert.rejects(run([{...fresh, department: second.department, abbreviation: 'WRONG'}]), /abbreviation differs/);
    await Counter.create({key: 'equipment-department:CNT-TB-BT-PAST', seq: 28});
    await assert.rejects(run([{...fresh, department: 'Bến Thủy - Phòng mới thử', abbreviation: 'PAST'}]), /prior issuance history/);
    assert.equal(await Equipment.countDocuments(), 3);
    assert.equal(await AuditLog.countDocuments(), 2);
    assert.equal(await journal.countDocuments({kind: 'purchased-equipment-position'}), 2);
    assert.equal(await journal.countDocuments({kind: 'purchased-equipment-batch'}), 2);
    assert.equal((await Counter.findOne({key: 'equipment-department:CNT-TB-BT-KTH'})).seq, 105);
    assert.deepEqual(await originalBytes(), before);
  });
