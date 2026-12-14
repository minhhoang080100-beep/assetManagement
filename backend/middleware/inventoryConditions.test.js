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
  assert.equal((await request(hcth, assetId, { ...edit, percent: 10 })).status, 409);
  const excepted = await (await request(hcth, assetId, { expectedRevision: 1, omitPercent: true, percent: null, note: 'Đã điều chuyển' })).json();
  assert.equal(excepted.omitPercent, true);
  const cleared = await (await request(hcth, assetId, { expectedRevision: 2, percent: null, note: '' })).json();
  assert.equal(cleared.manualPercent, null);
  assert.equal(cleared.omitPercent, false);
  assert.equal(cleared.sourcePercent, 61);
  assert.equal(cleared.previousPercent, 80);
  assert.equal(cleared.suggestedPercent, 70);
  assert.equal(cleared.revision, 3);
  assert.equal((await request(hcth, assetId, edit)).status, 409);
  assert.equal(await db.collection('auditlogs').countDocuments({ entity: 'Tình trạng kiểm kê dự kiến' }), 3);
  assert.equal(await db.collection('equipment').countDocuments({}), 0);
  assert.equal(await db.collection('inventoryaudits').countDocuments({}), 0);
});
