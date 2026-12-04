import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { devNull } from 'node:os';
import test from 'node:test';
import bcrypt from 'bcrypt';
import mongoose from 'mongoose';
import { buildIsolatedE2eMongoTarget } from './databaseSafety.js';
import { canReadWorkflow, departmentScopedQuery } from './accessControl.js';
import { canAccessAttachmentReferences } from './attachmentAccess.js';

const day = 86_400_000;
function grant(scopes) {
  return {
    isActive: true, reference: 'Test delegation', scopes,
    validFrom: new Date(Date.now() - day), validUntil: new Date(Date.now() + day),
  };
}

test('a maintenance delegation applies only to maintenance files and workflow reads', () => {
  const user = { role: 'DEPUTY_DIRECTOR', department: 'Office A', approvalDelegation: grant(['MAINTENANCE']) };
  const file = '/uploads/fixture.pdf';
  const foreignRecord = { department: 'Office B', attachment: file };
  assert.equal(canReadWorkflow(user, 'MAINTENANCE'), true);
  assert.equal(canReadWorkflow(user, 'PROCUREMENT'), false);
  assert.deepEqual(departmentScopedQuery(user), { department: 'Office A' });
  assert.deepEqual(departmentScopedQuery(user, 'DISPOSAL'), { department: 'Office A' });
  assert.equal(canAccessAttachmentReferences(user, file, { repair: foreignRecord }), false);
  assert.equal(canAccessAttachmentReferences(user, file, { procurement: foreignRecord }), false);
  assert.equal(canAccessAttachmentReferences(user, file, { notices: [{ status: 'Nháp', attachment: file }] }), false);
  assert.equal(canAccessAttachmentReferences(user, file, {
    maintenancePlans: [{ items: [{ ...foreignRecord, acceptance: { attachment: file } }] }],
  }), true);
});

test('approval, asset visibility and departmental sign-off use the current authority of the actor', {
  skip: !process.env.TEST_MONGODB_URI && 'Requires a disposable local MongoDB replica set',
}, async (t) => {
  const { uri, dbName } = buildIsolatedE2eMongoTarget({ testUri: process.env.TEST_MONGODB_URI });
  Object.assign(process.env, {
    DOTENV_CONFIG_PATH: devNull, NODE_ENV: 'test', PORT: '0',
    MONGODB_URI: uri, JWT_SECRET: randomBytes(32).toString('hex'),
    RELEASE_MAINTENANCE_MODE: 'false', RELEASE_ADMIN_PILOT: 'false',
    UPLOAD_STORAGE: 'gridfs', AUDIT_STORAGE: 'mongodb',
  });
  const { startServer } = await import('../server.js');
  const { stopAuditReliability } = await import('./auditReliability.js');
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
    } finally {
      await client.close();
    }
  });
  assert.equal(await db.listCollections().hasNext(), false);
  await db.createCollection('auditoutboxes');
  ownsDatabase = true;
  server = await startServer({ host: '127.0.0.1' });
  const base = 'http://127.0.0.1:' + server.address().port;
  const username = 'deputy_fixture';
  const password = randomBytes(24).toString('hex');
  const users = db.collection('users');
  const account = {
    department: 'Office A', password: await bcrypt.hash(password, 4),
    isActive: true, mustChangePassword: false, passwordVersion: 1,
  };
  const manager = 'manager_fixture';
  const maker = 'requester_fixture';
  await users.insertMany([
    { ...account, role: 'DEPUTY_DIRECTOR', username, fullName: 'Test deputy', approvalDelegation: grant(['MAINTENANCE']) },
    { ...account, role: 'MANAGER', username: manager, fullName: 'Test manager', isNamedAccount: true },
    { ...account, role: 'USER', username: maker, fullName: 'Test requester' },
  ]);
  async function loginAs(username) {
    const res = await fetch(base + '/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    assert.equal(res.status, 200);
    return { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (await res.json()).token };
  }
  const headers = await loginAs(username);
  const get = (path) => fetch(base + path, { headers });
  const decide = (path, status) => fetch(base + path, {
    method: 'PUT', headers, body: JSON.stringify({ status, rejectionReason: 'Test review' }),
  });
  const equipment = db.collection('equipment');
  await equipment.insertOne({ code: 'OWN', department: 'Office A' });
  const related = await equipment.insertOne({
    code: 'RELATED', department: 'Office B', supplier: 'Procurement-only details',
    history: [{ type: 'Bảo dưỡng', description: 'Maintenance result' }, { type: 'Kiểm kê', description: 'Inventory remarks' }],
  });
  await equipment.insertOne({ code: 'OTHER', department: 'Office B' });
  const maintenance = await db.collection('maintenanceplans').insertOne({
    title: 'Test maintenance', status: 'Chờ duyệt',
    items: [{ equipmentId: related.insertedId, equipmentCode: 'RELATED', department: 'Office B' }],
  });
  const procurement = await db.collection('procurementplans').insertOne({
    title: 'Test procurement', period: '2026', status: 'Chờ duyệt', sourceProcurements: [],
  });
  const maintenancePath = '/api/maintenance-plans/' + maintenance.insertedId;
  const procurementPath = '/api/procurement-plans/' + procurement.insertedId;
  const list = await get('/api/equipments');
  const visibleAssets = await list.json();
  assert.deepEqual(visibleAssets.map(row => row.code).sort(), ['OWN', 'RELATED']);
  const detail = await get('/api/equipments/RELATED');
  assert.equal(detail.status, 200);
  for (const asset of [visibleAssets.find(row => row.code === 'RELATED'), await detail.json()]) {
    assert.equal(asset.supplier, undefined);
    assert.deepEqual(asset.history.map(event => event.description), ['Maintenance result']);
  }
  assert.equal((await get('/api/equipments/OTHER')).status, 403);
  assert.equal((await get('/api/procurement-plans')).status, 403);
  assert.equal((await decide(procurementPath, 'TGĐ phê duyệt')).status, 403);

  for (const revoked of [
    { ...grant(['MAINTENANCE', 'PROCUREMENT']), isActive: false },
    { ...grant(['MAINTENANCE', 'PROCUREMENT']), validUntil: new Date(Date.now() - 1000) },
  ]) {
    await users.updateOne({ username }, { $set: { approvalDelegation: revoked } });
    assert.equal((await get('/api/equipments/RELATED')).status, 403);
    for (const path of [maintenancePath, procurementPath]) {
      assert.equal((await decide(path, 'TGĐ phê duyệt')).status, 403);
      assert.equal((await decide(path, 'Từ chối')).status, 403);
    }
  }
  await users.updateOne({ username }, { $set: { approvalDelegation: grant(['MAINTENANCE']) } });
  const maintenanceDecision = await decide(maintenancePath, 'Từ chối');
  assert.equal(maintenanceDecision.status, 200);
  assert.equal((await maintenanceDecision.json()).rejectedBy, username);
  await users.updateOne({ username }, { $set: { approvalDelegation: grant(['PROCUREMENT']) } });
  assert.equal((await get('/api/procurement-plans')).status, 200);
  const procurementDecision = await decide(procurementPath, 'Từ chối');
  assert.equal(procurementDecision.status, 200);
  assert.equal((await procurementDecision.json()).rejectedBy, username);

  await t.test('an already authenticated approver loses authority after a password or access reset', async () => {
    const { canApproveWorkflow } = await import('./workflowApproval.js');
    const current = await users.findOne({ username });
    const actor = { id: current._id.toString(), role: current.role, passwordVersion: current.passwordVersion };
    assert.equal(await canApproveWorkflow(actor, 'PROCUREMENT'), true);
    await users.updateOne({ username }, { $inc: { passwordVersion: 1 } });
    assert.equal(await canApproveWorkflow(actor, 'PROCUREMENT'), false);
    await users.updateOne({ username }, { $set: { passwordVersion: actor.passwordVersion, mustChangePassword: true } });
    assert.equal(await canApproveWorkflow(actor, 'PROCUREMENT'), false);
    await users.updateOne({ username }, { $set: { mustChangePassword: false } });
  });

  await t.test('only an independent, named manager can sign pending requests of the same department', async () => {
    const managerHeaders = await loginAs(manager);
    const makerHeaders = await loginAs(maker);
    const sign = (path, expectedRevision = 0, actor = managerHeaders) => fetch(base + path + '/department-confirmation', {
      method: 'POST', headers: actor, body: JSON.stringify({ expectedRevision, comment: 'Đã đối chiếu nhu cầu' }),
    });
    const initial = { department: 'Office A', requestedBy: maker, status: 'Chờ duyệt' };
    const revision = {
      title: 'Đề nghị thiết bị', reason: 'Nhu cầu của phòng', requesterName: 'Test requester',
      items: [{ name: 'Máy tính', quantity: 1, estimatedPrice: 10000 }],
    };
    const purchases = db.collection('procurementrequests');
    const repairs = db.collection('repairrequests');
    const purchase = await purchases.insertOne({ ...initial, ...revision, estimatedCost: 10000 });
    const repair = await repairs.insertOne({ ...initial, reqCode: 'SC-TEST', issue: 'Báo hỏng' });
    const purchasePath = '/api/procurements/' + purchase.insertedId;
    const repairPath = '/api/repairs/' + repair.insertedId;
    assert.equal((await sign(purchasePath, 0, makerHeaders)).status, 403);
    assert.equal((await sign(repairPath, 0, headers)).status, 403);
    for (const [collection, id, path] of [[purchases, purchase.insertedId, purchasePath], [repairs, repair.insertedId, repairPath]]) {
      const filter = { _id: id };
      await collection.updateOne(filter, { $set: { department: 'Office B' } });
      assert.equal((await sign(path)).status, 404);
      await collection.updateOne(filter, { $set: { department: 'Office A', requestedBy: manager } });
      assert.equal((await sign(path)).status, 403);
      await collection.updateOne(filter, { $unset: { requestedBy: '' } });
      assert.equal((await sign(path)).status, 403);
      await collection.updateOne(filter, { $set: { requestedBy: maker } });
      await users.updateOne({ username: manager }, { $unset: { isNamedAccount: '' } });
      assert.equal((await sign(path)).status, 403);
      await users.updateOne({ username: manager }, { $set: { isNamedAccount: true } });
      assert.equal((await sign(path, 1)).status, 409);
      const attempts = await Promise.all([sign(path), sign(path)]);
      assert.deepEqual(attempts.map(res => res.status).sort(), [200, 409]);
      const doc = await collection.findOne(filter);
      assert.equal(doc.status, 'Chờ duyệt');
      assert.equal(doc.departmentConfirmation.username, manager);
      assert.equal(doc.departmentConfirmation.fullName, 'Test manager');
      assert.equal(doc.departmentConfirmation.department, initial.department);
      assert.equal(doc.departmentConfirmation.revision, 0);
      assert.equal(doc.departmentConfirmation.comment, 'Đã đối chiếu nhu cầu');
      assert.ok(doc.departmentConfirmation.confirmedAt instanceof Date);
      assert.equal(await db.collection('auditlogs').countDocuments({
        action: 'XÁC NHẬN ĐƠN VỊ', user: manager, entityId: doc.reqCode || String(id),
      }), 1);
    }
    await purchases.updateOne({ _id: purchase.insertedId }, { $set: { status: 'Từ chối' } });
    const revise = actor => fetch(base + purchasePath + '/revise', {
      method: 'PATCH', headers: actor, body: JSON.stringify(revision),
    });
    assert.equal((await revise(makerHeaders)).status, 200);
    const revised = await purchases.findOne({ _id: purchase.insertedId });
    assert.equal(revised.departmentConfirmation, undefined);
    assert.equal(revised.revisionCount, 1);
    assert.equal((await sign(purchasePath, 0)).status, 409);
    assert.equal((await sign(purchasePath, 1)).status, 200);
    await purchases.updateOne({ _id: purchase.insertedId }, { $set: { status: 'Từ chối' } });
    assert.equal((await revise(managerHeaders)).status, 200);
    assert.equal((await sign(purchasePath, 2)).status, 403);
  });
});
