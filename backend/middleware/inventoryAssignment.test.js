import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { devNull } from 'node:os';
import test from 'node:test';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcrypt';
import { buildIsolatedE2eMongoTarget } from '../helpers/databaseSafety.js';

test('inventory assignments govern report reads and draft edits without granting catalog, directory or closing rights', {
  skip: !process.env.TEST_MONGODB_URI && 'Requires a disposable local MongoDB replica set',
}, async (t) => {
  const { uri, dbName } = buildIsolatedE2eMongoTarget({ testUri: process.env.TEST_MONGODB_URI });
  Object.assign(process.env, {
    DOTENV_CONFIG_PATH: devNull, NODE_ENV: 'test', PORT: '0', MONGODB_URI: uri,
    JWT_SECRET: randomBytes(32).toString('hex'), RELEASE_MAINTENANCE_MODE: 'false',
    RELEASE_ADMIN_PILOT: 'false', AUDIT_STORAGE: 'mongodb', UPLOAD_STORAGE: 'gridfs',
  });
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
  const api = 'http://127.0.0.1:' + server.address().port + '/api';
  const units = { local: 'Đơn vị kiểm kê', visiting: 'Đơn vị phối hợp' };
  const fixtureHash = await bcrypt.hash(randomBytes(20).toString('hex'), 4);
  async function account(username, role, department, { isActive = true, isNamedAccount } = {}) {
    const row = { username, role, department, fullName: username, password: fixtureHash, isActive, mustChangePassword: false, passwordVersion: 1 };
    if (isNamedAccount !== undefined) row.isNamedAccount = isNamedAccount;
    const { insertedId } = await db.collection('users').insertOne(row);
    return { id: String(insertedId), token: jwt.sign({ id: insertedId, passwordVersion: 1 }, process.env.JWT_SECRET) };
  }
  const hcth = await account('hcth', 'HCTH', 'HCTH');
  const local = await account('local', 'USER', units.local, { isNamedAccount: true });
  const visitor = await account('visitor', 'MANAGER', units.visiting, { isNamedAccount: true });
  const disabled = await account('disabled', 'USER', units.local, { isActive: false, isNamedAccount: true });
  const unmarked = await account('legacy', 'USER', units.local);
  const shared = await account('shared', 'MANAGER', units.visiting, { isNamedAccount: false });
  const admin = await account('admin', 'ADMIN', 'Quản trị');
  const deputy = await account('deputy', 'DEPUTY_DIRECTOR', 'Ban giám đốc');
  await db.collection('users').updateOne({ username: 'deputy' }, { $set: { approvalDelegation: {
    isActive: true, reference: 'Ủy quyền thanh lý', scopes: ['DISPOSAL'],
    validFrom: new Date(Date.now() - 86400000), validUntil: new Date(Date.now() + 86400000),
  } } });
  await db.collection('equipment').insertOne({ code: 'TS-1', name: 'Máy in', department: units.local, status: 'Tốt', condition: 100 });
  async function request(actor, method, path, body, expected) {
    const res = await fetch(api + path, { method, headers: { Authorization: 'Bearer ' + actor.token, 'Content-Type': 'application/json' },
      ...(body && { body: JSON.stringify(body) }) });
    const json = await res.json();
    if (expected !== undefined) assert.equal(res.status, expected, method + ' ' + path + ': ' + JSON.stringify(json));
    return { status: res.status, json };
  }
  const dir = '/inventory/counters';
  const audits = '/inventory/audits';
  const eligible = (await request(hcth, 'GET', dir, null, 200)).json;
  assert.deepEqual(eligible.map(u => u.username).sort(), ['local', 'visitor']);
  assert.deepEqual(Object.keys(eligible[0]).sort(), ['_id', 'department', 'fullName', 'identityVersion', 'username']);
  assert.ok(eligible.every(person => person.identityVersion === 0));
  await request(visitor, 'GET', dir, null, 403);
  const meta = { department: units.local, period: '2026', title: 'Kiểm kê năm 2026' };
  await request(visitor, 'POST', audits, meta, 403);
  const report = (await request(hcth, 'POST', audits, meta, 201)).json;
  const url = audits + '/' + report._id;
  const read = async (actor, status) => (await request(actor, 'GET', url, null, status)).json;
  const assignReason = 'Bổ sung người kiểm theo quyết định 01';
  const revokeReason = 'Kết thúc nhiệm vụ kiểm đếm';
  const assign = (expectedRevision, counterIds, status, actor = hcth) =>
    request(actor, 'PUT', url + '/counters', {
      expectedRevision, counters: counterIds.map(userId => ({ userId, identityVersion: 0 })), reason: counterIds.length ? assignReason : revokeReason,
    }, status);
  const count = (actor, expectedRevision, status, inspectorName) => request(actor, 'PATCH', url + '/items/TS-1', {
    expectedRevision, presence: 'found', actualStatus: 'Tốt', condition: 81, recommendation: 'Không',
    inspectorName,
  }, status);
  let rev = report.revision;
  assert.equal(report.canRecord, true);
  assert.equal((await read(local, 200)).canRecord, false);
  await read(visitor, 404);
  await read(deputy, 404);
  await count(local, rev, 403);
  const oldClient = (await count(hcth, rev, 200)).json;
  assert.equal(oldClient.items[0].inspectorName, undefined);
  assert.equal(oldClient.items[0].checkedBy, 'hcth');
  const fieldInspector = 'Nguyễn Thị An';
  const delegated = (await request(hcth, 'PATCH', url + '/items/TS-1', {
    expectedRevision: oldClient.revision, presence: 'missing', note: 'Đang đối chiếu tại kho', inspectorName: ' ' + fieldInspector + ' ',
  }, 200)).json;
  assert.equal(delegated.items[0].inspectorName, fieldInspector);
  assert.equal(delegated.items[0].checkedById, hcth.id);
  const correction = (await count(hcth, delegated.revision, 200)).json;
  assert.equal(correction.items[0].inspectorName, fieldInspector);
  rev = correction.revision;
  await assign(rev, [disabled.id], 409);
  await assign(rev, [unmarked.id], 409);
  await assign(rev, [shared.id], 409);
  await assign(rev, [admin.id], 409);
  await assign(rev, [visitor.id], 403, local);
  await assign(rev, [visitor.id, visitor.id], 400);
  for (const reason of [undefined, '   ', 'a'.repeat(501)]) {
    await request(hcth, 'PUT', url + '/counters', {
      expectedRevision: rev, counters: [{ userId: visitor.id, identityVersion: 0 }], reason,
    }, 400);
  }
  await request(hcth, 'PUT', url + '/counters', { expectedRevision: rev, counters: [{ userId: visitor.id }], reason: assignReason }, 400);
  const assigned = (await assign(rev, [visitor.id], 200)).json;
  assert.equal(assigned.counters[0].userId, visitor.id);
  assert.equal(assigned.counters[0].identityVersion, 0);
  rev = assigned.revision;
  const actorDescription = `visitor - visitor (${visitor.id}, ${units.visiting}, phiên bản định danh 0)`;
  const assignmentLogs = db.collection('auditlogs');
  assert.equal(await assignmentLogs.countDocuments({ entityId: report._id, user: 'hcth',
    details: `Phân công người kiểm đếm. Trước: chưa phân công. Sau: ${actorDescription}.\nCăn cứ: ${assignReason}`,
  }), 1);
  assert.equal((await read(visitor, 200)).canRecord, true);
  assert.equal(Object.hasOwn(await read(local, 200), 'counters'), false);
  assert.equal((await request(visitor, 'GET', audits, null, 200)).json.length, 1);
  assert.deepEqual((await request(visitor, 'GET', '/equipments', null, 200)).json, []);
  await count(visitor, rev, 403, fieldInspector);
  const line = (await count(visitor, rev, 200)).json;
  rev = line.revision;
  assert.equal(line.items[0].inspectorName, 'visitor');
  assert.equal(line.items[0].checkedBy, 'visitor');
  assert.equal(line.items[0].checkedById, visitor.id);
  assert.equal(line.items[0].checkedByName, 'visitor');
  assert.ok(line.items[0].checkedAt);
  assert.equal(Object.hasOwn(line, 'counters'), false);
  assert.equal((await db.collection('equipment').findOne({ code: 'TS-1' })).condition, 100);
  const extra = { equipmentName: 'Tài sản ngoài sổ', note: 'Đã đối chiếu' };
  await request(visitor, 'POST', url + '/extras', { ...extra, inspectorName: fieldInspector, expectedRevision: rev }, 403);
  const withExtra = (await request(visitor, 'POST', url + '/extras', { ...extra, expectedRevision: rev }, 201)).json;
  const extraUrl = url + '/extras/' + withExtra.extras[0]._id;
  assert.equal(withExtra.extras[0].checkedById, visitor.id);
  assert.equal(withExtra.extras[0].checkedByName, 'visitor');
  assert.equal(withExtra.extras[0].inspectorName, 'visitor');
  const editedExtra = (await request(hcth, 'PATCH', extraUrl, {
    ...extra, note: 'Đối chiếu lại', inspectorName: fieldInspector, expectedRevision: withExtra.revision,
  }, 200)).json;
  assert.equal(editedExtra.extras[0].inspectorName, fieldInspector);
  assert.equal(editedExtra.extras[0].checkedById, hcth.id);
  const oldClientExtra = (await request(hcth, 'PATCH', extraUrl, { ...extra, expectedRevision: editedExtra.revision }, 200)).json;
  assert.equal(oldClientExtra.extras[0].inspectorName, fieldInspector);
  rev = (await request(visitor, 'POST', extraUrl + '/remove', { expectedRevision: oldClientExtra.revision }, 200)).json.revision;
  assert.ok(await assignmentLogs.findOne({ entityId: report._id, user: 'hcth', details: /Người kiểm kê: Nguyễn Thị An\./ }));
  assert.ok(await assignmentLogs.findOne({ entityId: report._id, user: 'hcth', details: /Người kiểm kê: visitor → Nguyễn Thị An\./ }));
  await request(visitor, 'PUT', url, { status: 'Hoàn tất', expectedRevision: rev }, 403);
  await db.collection('users').updateOne({ username: 'visitor' }, { $set: { isNamedAccount: false } });
  await read(visitor, 404);
  await count(visitor, rev, 403);
  await db.collection('users').updateOne({ username: 'visitor' }, { $set: { isNamedAccount: true, fullName: 'Người tiếp quản' } });
  await read(visitor, 404);
  await count(visitor, rev, 403);
  await db.collection('users').updateOne({ username: 'visitor' }, { $set: { fullName: 'visitor' } });
  await db.collection('users').updateOne({ username: 'visitor' }, { $set: { department: 'Phòng mới' } });
  await read(visitor, 404);
  await count(visitor, rev, 403);
  await db.collection('users').updateOne({ username: 'visitor' }, { $set: { department: units.visiting, isActive: false } });
  await count(visitor, rev, 401);
  await db.collection('users').updateOne({ username: 'visitor' }, { $set: { isActive: true } });
  await request(hcth, 'PUT', url + '/counters', { expectedRevision: rev, counters: [] }, 400);
  const raced = await Promise.all([assign(rev, []), count(visitor, rev)]);
  assert.equal(raced.filter(result => result.status === 200).length, 1);
  const [revoke, observation] = raced;
  rev = revoke.status === 200 ? revoke.json.revision : (await assign(observation.json.revision, [], 200)).json.revision;
  assert.equal(await assignmentLogs.countDocuments({ entityId: report._id, user: 'hcth',
    details: `Phân công người kiểm đếm. Trước: ${actorDescription}. Sau: chưa phân công.\nCăn cứ: ${revokeReason}`,
  }), 1);
  await read(visitor, 404);
  await count(visitor, rev, 403);
  await assign(rev - 1, [visitor.id], 409);
  rev = (await assign(rev, [visitor.id], 200)).json.revision;
  // Re-attesting the same account with an unchanged name and unit must not revive a previous assignment.
  const personUrl = '/users/' + visitor.id;
  await request(admin, 'PUT', personUrl, { isNamedAccount: false, accessReason: 'Đối chiếu lại chủ tài khoản' }, 200);
  const temporary = 'Qa-1' + randomBytes(16).toString('hex');
  const privatePassword = 'Qa-2' + randomBytes(16).toString('hex');
  await request(admin, 'PUT', personUrl, { isNamedAccount: true, namedAccountPassword: temporary, accessReason: 'Đã bàn giao lại' }, 200);
  await read(visitor, 401);
  const tempSession = (await request(visitor, 'POST', '/auth/login', { username: 'visitor', password: temporary }, 200)).json;
  await request(tempSession, 'POST', '/auth/change-password', { currentPassword: temporary, newPassword: privatePassword }, 200);
  const newSession = (await request(visitor, 'POST', '/auth/login', { username: 'visitor', password: privatePassword }, 200)).json;
  await read(newSession, 404);
  await count(newSession, rev, 403);
  await assign(rev, [visitor.id], 409);
  assert.equal((await read(hcth, 200)).revision, rev);
  const candidate = (await request(hcth, 'GET', dir, null, 200)).json.find(person => person._id === visitor.id);
  assert.equal(candidate.identityVersion, 2);
  rev = (await request(hcth, 'PUT', url + '/counters', {
    expectedRevision: rev, counters: [{ userId: visitor.id, identityVersion: candidate.identityVersion }], reason: 'Xác nhận người được bàn giao',
  }, 200)).json.revision;
  assert.equal((await read(newSession, 200)).canRecord, true);
  await db.collection('users').deleteOne({ username: 'visitor' });
  const replacement = await account('visitor', 'MANAGER', units.visiting, { isNamedAccount: true });
  await read(replacement, 404);
  rev = (await assign(rev, [replacement.id], 200)).json.revision;
  const closed = (await request(hcth, 'PUT', url, { status: 'Hoàn tất', expectedRevision: rev }, 200)).json;
  assert.equal(closed.canRecord, false);
  await read(replacement, 404);
  await assign(closed.revision, [], 409);
  assert.equal((await read(local, 200)).canRecord, false);
  assert.ok(await db.collection('auditlogs').findOne({ entityId: report._id, details: { $regex: visitor.id } }));
});
