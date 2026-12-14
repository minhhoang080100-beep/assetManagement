import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { devNull } from 'node:os';
import test from 'node:test';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { buildIsolatedE2eMongoTarget } from '../helpers/databaseSafety.js';

test('annual condition drafts preserve source facts, limit role access and retry individual reviews safely', {
  skip: !process.env.TEST_MONGODB_URI && 'Requires a disposable MongoDB replica set',
}, async t => {
  const { uri, dbName } = buildIsolatedE2eMongoTarget({ testUri: process.env.TEST_MONGODB_URI });
  Object.assign(process.env, { DOTENV_CONFIG_PATH: devNull, NODE_ENV: 'test', PORT: '0', MONGODB_URI: uri,
    JWT_SECRET: randomBytes(32).toString('hex'), RELEASE_MAINTENANCE_MODE: 'false',
    RELEASE_ADMIN_PILOT: 'false', AUDIT_STORAGE: 'mongodb', UPLOAD_STORAGE: 'gridfs' });
  const { startServer } = await import('../server.js');
  const { stopAuditReliability } = await import('../helpers/auditReliability.js');
  const client = await mongoose.mongo.MongoClient.connect(uri);
  const db = client.db(dbName);
  let ownsDatabase = false;
  let server;
  t.after(async () => {
    try {
      if (server) await new Promise(resolve => server.close(resolve));
      await stopAuditReliability({ replay: false });
      await mongoose.disconnect();
      if (ownsDatabase) await db.dropDatabase();
    } finally { await client.close(); }
  });
  assert.equal(await db.listCollections().hasNext(), false);
  await db.createCollection('auditoutboxes');
  ownsDatabase = true;
  server = await startServer({ host: '127.0.0.1' });
  const url = 'http://127.0.0.1:' + server.address().port + '/api/inventory/conditions/2026';
  async function login(role) {
    const { insertedId } = await db.collection('users').insertOne({ username: role.toLowerCase(), role, department: 'Test',
      isActive: true, mustChangePassword: false, passwordVersion: 1 });
    return jwt.sign({ id: insertedId, passwordVersion: 1 }, process.env.JWT_SECRET);
  }
  const hcth = await login('HCTH'), director = await login('DIRECTOR'), admin = await login('ADMIN');
  const unitUser = await login('USER');
  const request = (token, id, body) => fetch(id ? url + '/' + id : url, {
    method: body ? 'PUT' : 'GET', headers: { ...(token && { Authorization: 'Bearer ' + token }), 'Content-Type': 'application/json' },
    ...(body && { body: JSON.stringify(body) }),
  });
  assert.equal((await request(undefined)).status, 401);
  assert.equal((await request(hcth)).status, 404);
  assert.equal((await request(admin)).status, 403);

  const drafts = db.collection('inventoryconditiondrafts');
  const initial = { kind: 'equipment', period: 2026, site: 'CL', equipmentId: new mongoose.Types.ObjectId(),
    code: 'UNIT-TEST', name: 'Thiết bị mẫu thử', department: 'Test', previousPercent: 80, suggestedPercent: 70,
    sourcePercent: 61, sourceRef: 'Sheet!99', source2026Ref: 'New!99', basis: 'individual', holdSuggestion: false };
  const { insertedId: assetId } = await drafts.insertOne(initial);
  const { insertedId: exceptionId } = await drafts.insertOne({ kind: 'exception', period: 2026, site: 'BT', name: 'Thiếu mã' });
  const { insertedId: otherSiteId } = await drafts.insertOne({ ...initial, _id: new mongoose.Types.ObjectId(), site: 'VP' });
  await drafts.insertOne({ ...initial, _id: new mongoose.Types.ObjectId(), period: 2025 });
  const list = await (await request(director)).json();
  assert.deepEqual(list.records.map(r => r._id), [String(assetId)]);
  assert.deepEqual(list.exceptions.map(r => r._id), [String(exceptionId)]);
  assert.equal((await request(unitUser)).status, 403);
  const catalog = db.collection('equipment');
  const otherId = new mongoose.Types.ObjectId();
  await catalog.insertMany([
    { _id: initial.equipmentId, code: 'RENAMED', legacyCode: 'OLD-TAG', name: initial.name, department: 'Test', condition: 80 },
    { _id: otherId, code: 'OTHER', name: initial.name, department: 'Another room' },
    { code: initial.code, name: initial.name, department: 'Test' }, // Same source code, different asset.
  ]);
  await drafts.insertOne({ ...initial, _id: new mongoose.Types.ObjectId(), equipmentId: otherId, sourcePercent: 99 });
  const read = (path = '') => fetch(new URL('/api/equipments' + path, url), {
    headers: { Authorization: 'Bearer ' + unitUser },
  });
  const assets = await (await read()).json();
  assert.deepEqual(assets.map(asset => asset.code).sort(), ['RENAMED', initial.code].sort());
  assert.equal(assets.find(asset => asset.code === initial.code).inventoryCondition, null);
  const baseline = { period: 2026, previousPercent: 80, basis: 'individual' };
  const record = { ...baseline, percent: 61, source: 'recorded' };
  assert.deepEqual(assets.find(asset => asset.code === 'RENAMED').inventoryCondition, record);
  assert.deepEqual((await (await read('/OLD-TAG')).json()).inventoryCondition, record);
  assert.equal((await read('/OTHER')).status, 403);
  const edit = { percent: 0, note: 'Đã đối chiếu', expectedRevision: 0 };
  assert.equal((await request(director, assetId, edit)).status, 403);
  for (const id of [exceptionId, otherSiteId, 'not-a-record']) assert.equal((await request(hcth, id, edit)).status, 404);
  for (const invalid of [{ percent: -1 }, { percent: 100.1 }, { percent: '20' }, { omitPercent: true },
    { omitPercent: true, percent: null, note: ' ' }, { needsReview: false }]) {
    assert.equal((await request(hcth, assetId, { ...edit, ...invalid })).status, 400);
  }

  const duplicates = await Promise.all([request(hcth, assetId, edit), request(hcth, assetId, edit)]);
  for (const response of duplicates) {
    assert.equal(response.status, 200);
    const row = await response.json();
    assert.equal(row.manualPercent, 0);
    assert.equal(row.revision, 1);
    assert.equal(row.reviewedBy, 'hcth');
  }
  const ownDetail = async () => (await read('/RENAMED')).json();
  assert.deepEqual((await ownDetail()).inventoryCondition, { ...baseline, percent: 0, source: 'manual' });
  assert.equal((await ownDetail()).condition, 80);
  assert.equal((await request(hcth, assetId, { ...edit, percent: 10 })).status, 409);
  const excepted = await (await request(hcth, assetId, { expectedRevision: 1, omitPercent: true, percent: null, note: 'Đã điều chuyển' })).json();
  assert.equal(excepted.omitPercent, true);
  assert.deepEqual((await ownDetail()).inventoryCondition, { ...baseline, percent: null, source: 'omitted' });
  const cleared = await (await request(hcth, assetId, { expectedRevision: 2, percent: null, note: '' })).json();
  assert.equal(cleared.manualPercent, null);
  assert.equal(cleared.omitPercent, false);
  assert.equal(cleared.sourcePercent, 61);
  assert.equal(cleared.previousPercent, 80);
  assert.equal(cleared.suggestedPercent, 70);
  assert.equal(cleared.revision, 3);
  assert.deepEqual((await ownDetail()).inventoryCondition, record);
  assert.equal((await request(hcth, assetId, edit)).status, 409);
  assert.equal(await db.collection('auditlogs').countDocuments({ entity: 'Tình trạng kiểm kê dự kiến' }), 3);
  assert.equal(await catalog.countDocuments({}), 3);
  assert.equal((await catalog.findOne({ _id: initial.equipmentId })).condition, 80);
  await drafts.updateOne({ _id: assetId }, { $unset: { sourcePercent: '' }, $set: { previousPercent: 0, suggestedPercent: 0, basis: 'group' } });
  const group = { period: 2026, previousPercent: 0, basis: 'group' };
  assert.deepEqual((await ownDetail()).inventoryCondition, { ...group, percent: 0, source: 'estimated' });
  await drafts.updateOne({ _id: assetId }, { $set: { holdSuggestion: true } });
  assert.deepEqual((await ownDetail()).inventoryCondition, { ...group, percent: null, source: 'unresolved' });
  await drafts.updateOne({ _id: assetId }, { $unset: { previousPercent: '' }, $set: { basis: 'purchased', suggestedPercent: 100, holdSuggestion: false } });
  await catalog.updateOne({ _id: initial.equipmentId }, { $set: { purchaseYear: 2026 } });
  assert.deepEqual((await ownDetail()).inventoryCondition, { period: 2026, previousPercent: null, basis: 'purchased', percent: 100, source: 'estimated' });
  await catalog.updateOne({ _id: initial.equipmentId }, { $set: { purchaseYear: 2024 } });
  const corrected = (await (await request(hcth)).json()).records.find(row => row._id === String(assetId));
  assert.equal(corrected.currentSuggestedPercent, null);
  assert.equal(corrected.currentBasis, 'unresolved');
  assert.equal(corrected.suggestedPercent, 100); // Preserve original source snapshot.
  assert.equal((await ownDetail()).inventoryCondition.percent, null);
  await drafts.updateOne({ _id: assetId }, { $set: { sourcePercent: 60 } });
  assert.equal((await ownDetail()).inventoryCondition.percent, 60);
  await drafts.updateOne({ _id: assetId }, { $set: { manualPercent: 0 } });
  assert.deepEqual((await ownDetail()).inventoryCondition, { period: 2026, previousPercent: null, basis: 'unresolved', percent: 0, source: 'manual' });
  await drafts.updateOne({ _id: assetId }, { $unset: { sourcePercent: '', manualPercent: '' } });
  await drafts.updateOne({ _id: assetId }, { $unset: { basis: '', suggestedPercent: '' } });
  assert.deepEqual((await ownDetail()).inventoryCondition, { period: 2026, previousPercent: null, basis: null, percent: null, source: 'unresolved' });
  assert.equal(await db.collection('inventoryaudits').countDocuments({}), 0);
  const { registerAdditionsFor2026 } = await import('../helpers/importConditionDrafts.js');
  const additions = [
    ['Cửa Lò - Kho', 2026], ['Bến Thủy - Kho', 2022], ['A7 - Kho', 2026], ['Văn phòng cảng - Kho', 2025],
  ].map(([department, purchaseYear], i) => ({ _id: new mongoose.Types.ObjectId(), department, purchaseYear,
    code: 'NEW-' + i, name: 'Thiết bị mới đăng ký ' + i }));
  const additionScope = { equipmentId: { $in: additions.map(item => item._id) } };
  const session = await mongoose.startSession();
  try {
    const register = date => session.withTransaction(() => registerAdditionsFor2026(additions, session, new Date(date)));
    await register('2026-12-14T03:00:00Z');
    assert.equal(await drafts.countDocuments(additionScope), 0);
    await db.collection('release_migrations').insertOne({ _id: 'inventory-condition-drafts:2026:CL-BT' });
    await register('2026-12-31T17:00:00Z'); // 1 January 2027 in Vietnam.
    assert.equal(await drafts.countDocuments(additionScope), 0);
    await register('2026-12-14T03:00:00Z');
    const added = await drafts.find(additionScope).sort({ code: 1 }).toArray();
    assert.deepEqual(added.map(r => [r.site, r.basis, r.suggestedPercent]), [
      ['CL', 'purchased', 100], ['BT', 'unresolved', null],
    ]);
    assert.deepEqual(added.map(r => r.previousPercent), [null, null]);
  } finally { await session.endSession(); }

  const movedIn = { _id: new mongoose.Types.ObjectId(), code: 'RECEIVED-PRINTER', name: 'Máy in mượn',
    department: 'Cửa Lò - Kho', purchaseYear: 2026, assetProfile: { values: { observedLocation: 'Kệ số 3' } },
    assetMovements: [
      { kind: 'transfer', status: 'received', effectiveOn: '2026-08-01', fromDepartment: 'A7 - Kho',
        toDepartment: 'Cửa Lò - Kho', reference: 'DC-1' },
      { kind: 'loan', status: 'received', effectiveOn: '2026-09-01', fromDepartment: 'Cửa Lò - Kho',
        toDepartment: 'Bến Thủy - Kho', reference: 'MUON-2' },
    ] };
  await catalog.insertOne(movedIn);
  const findAnnual = async id => (await (await request(hcth)).json()).records.find(row => row.equipmentId === String(id));
  const incoming = await findAnnual(movedIn._id);
  assert.equal(incoming.currentDepartment, 'Cửa Lò - Kho');
  assert.equal(incoming.borrowedBy, 'Bến Thủy - Kho');
  assert.equal(incoming.observedLocation, 'Kệ số 3');
  assert.equal(incoming.currentBasis, 'purchased');
  assert.equal(await drafts.countDocuments({ equipmentId: movedIn._id }), 0);
  const equipmentRead = async () => (await (await fetch(new URL('/api/equipments/' + movedIn.code, url), {
    headers: { Authorization: 'Bearer ' + hcth },
  })).json()).inventoryCondition;
  assert.equal((await equipmentRead()).percent, 100);
  const link = incoming._id + '?receivedEquipment=' + movedIn._id;
  const input = { expectedRevision: 0, percent: 76, omitPercent: false, note: 'Đánh giá tại nơi mượn' };
  const saved = await Promise.all([request(hcth, link, input), request(hcth, link, input)]);
  for (const res of saved) {
    assert.equal(res.status, 200);
    assert.equal((await res.json()).manualPercent, 76);
  }
  assert.equal(await drafts.countDocuments({ equipmentId: movedIn._id }), 1);
  await catalog.updateOne({ _id: movedIn._id }, { $set: { department: 'Văn phòng cảng - Kho', purchaseYear: 2020 },
    $push: { assetMovements: { kind: 'transfer', status: 'received', effectiveOn: '2026-12-01', fromDepartment: 'Cửa Lò - Kho',
      toDepartment: 'Văn phòng cảng - Kho', reference: 'DC-3' } } });
  const outbound = await findAnnual(movedIn._id);
  assert.equal(outbound.department, 'Cửa Lò - Kho');
  assert.equal(outbound.currentDepartment, 'Văn phòng cảng - Kho');
  assert.equal(outbound.borrowedBy, null);
  assert.equal(outbound.currentSuggestedPercent, null);
  assert.equal((await equipmentRead()).percent, 76);
});
