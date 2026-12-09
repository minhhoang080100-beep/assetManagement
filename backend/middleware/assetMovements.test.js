import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, randomBytes } from 'node:crypto';
import { devNull } from 'node:os';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { buildIsolatedE2eMongoTarget } from '../helpers/databaseSafety.js';

test('asset handoffs preserve ownership, party scope, dates and one confirmed chain', {
  skip: !process.env.TEST_MONGODB_URI && 'Requires disposable local MongoDB replica set',
}, async t => {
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
  const base = 'http://127.0.0.1:' + server.address().port + '/api';
  const A = 'Cửa Lò - Phòng An toàn', B = 'Bến Thủy - Phòng Kỹ thuật', C = 'Văn phòng Cảng - Hội trường tầng 5';
  async function account(username, role, department) {
    const { insertedId } = await db.collection('users').insertOne({
      username, fullName: username, role, department, isActive: true, mustChangePassword: false, passwordVersion: 1,
    });
    return jwt.sign({ id: insertedId, passwordVersion: 1 }, process.env.JWT_SECRET);
  }
  const a = await account('sender', 'USER', A), b = await account('receiver', 'MANAGER', B);
  const hcth = await account('office', 'HCTH', 'Văn phòng Cảng - Phòng Hành chính tổng hợp');
  const c = await account('third', 'USER', C), admin = await account('system', 'ADMIN', A);
  await db.collection('equipment').insertOne({ code: 'TS-1', department: A, name: 'Máy in', status: 'Tốt', custodianName: 'Người giữ cũ' });
  async function request(actor, method, path, data, status) {
    const response = await fetch(base + path, { method, headers: { Authorization: 'Bearer ' + actor, 'Content-Type': 'application/json' },
      body: data === undefined ? undefined : JSON.stringify(data) });
    const result = await response.json();
    if (status !== undefined) assert.equal(response.status, status, JSON.stringify(result));
    return { status: response.status, result };
  }
  const list = '/asset-movements';
  const path = list + '/TS-1';
  const asset = async who => (await request(who, 'GET', list, undefined, 200)).result[0];
  const issue = (who, payload, status) => request(who, 'POST', path, payload, status);
  const decide = (who, move, revision, decision, status, note) => request(who, 'POST', path + '/' + move._id + '/decision', { revision, decision, note }, status);
  const loan = { kind: 'loan', revision: 0, toDepartment: B, reference: 'M-1', effectiveOn: '2025-01-01', dueOn: '2025-01-02' };
  assert.equal((await asset(a)).holderConfirmed, false);
  assert.equal(await asset(b), undefined);
  await issue(admin, loan, 403);
  await issue(b, loan, 404);
  await issue(a, { ...loan, effectiveOn: '2025-02-30' }, 400);
  await issue(a, { ...loan, dueOn: '2024-12-31' }, 400);
  await issue(a, { ...loan, toDepartment: A }, 400);
  const attempts = await Promise.all([issue(a, loan), issue(a, loan)]);
  assert.deepEqual(attempts.map(r => r.status).sort(), [201, 409]);
  const sent = await asset(b);
  const first = sent.movements[0];
  assert.equal(sent.movements.length, 1);
  assert.equal(sent.holderConfirmed, false);
  assert.equal(first.receive, true);
  assert.equal(await asset(c), undefined);
  await decide(a, first, 1, 'receive', 403);
  await decide(b, first, 0, 'receive', 409);
  const received = (await decide(b, first, 1, 'receive', 200)).result;
  assert.deepEqual([received.department, received.holder, received.overdue, received.available], [A, B, true, ['return']]);
  await request(b, 'GET', '/equipments/TS-1', undefined, 403);
  const owned = (await request(a, 'GET', '/equipments/TS-1', undefined, 200)).result;
  assert.equal(owned.assetMovements, undefined);
  const openReturn = await issue(b, { kind: 'return', effectiveOn: '2025-01-03', reference: 'TRA-1', revision: 2 }, 201);
  let ret = openReturn.result.movements.at(-1);
  assert.equal(ret.toDepartment, A);
  await decide(a, ret, 3, 'cancel', 400);
  const cancelled = (await decide(a, ret, 3, 'cancel', 200, 'Chưa nhận được máy')).result;
  assert.equal(cancelled.holder, B);
  ret = (await issue(b, { kind: 'return', effectiveOn: '2025-01-04', reference: 'TRA-2', revision: 4 }, 201)).result.movements.at(-1);
  const returned = (await decide(a, ret, 5, 'receive', 200)).result;
  assert.deepEqual([returned.department, returned.holder, returned.overdue], [A, A, false]);
  const transfer = { kind: 'transfer', revision: 6, toDepartment: C, effectiveOn: '2025-01-05', reference: 'QĐ-1' };
  await issue(hcth, { ...transfer, effectiveOn: '2025-01-03' }, 400);
  await issue(a, transfer, 403);
  const transferring = (await issue(hcth, transfer, 201)).result.movements.at(-1);
  assert.equal((await asset(c)).department, A);
  const after = (await decide(c, transferring, 7, 'receive', 200)).result;
  assert.deepEqual([after.department, after.holder, after.holderConfirmed], [C, C, true]);
  const formerBorrower = await asset(b);
  assert.equal(formerBorrower.department, undefined);
  assert.ok(formerBorrower.movements.every(m => m.kind !== 'transfer'));
  const at = async (who, date) => (await request(who, 'GET', path + '/as-of?date=' + date, undefined, 200)).result.custody;
  assert.equal(await at(hcth, '2024-12-31'), null);
  assert.equal((await at(hcth, '2025-01-02')).holder, B);
  assert.equal((await at(hcth, '2025-01-04')).department, A);
  assert.equal((await at(hcth, '2025-01-05')).department, C);
  assert.equal(await at(b, '2025-01-05'), null);
  const catalog = (await request(c, 'GET', '/equipments/TS-1', undefined, 200)).result;
  assert.equal(catalog.custodianName, undefined);
  assert.equal(catalog.assetMovements, undefined);
  assert.equal(await db.collection('auditlogs').countDocuments({ entity: 'Giao nhận thiết bị' }), 8);

  const { insertedId: assetId } = await db.collection('equipment').insertOne({ code: 'TS-2', department: A, name: 'Máy quét', status: 'Tốt' });
  const repair = await db.collection('repairrequests').insertOne({ equipmentCode: 'TS-2', status: 'Chờ duyệt' });
  const second = list + '/TS-2';
  await request(a, 'POST', second, loan, 409);
  await db.collection('repairrequests').deleteOne({ _id: repair.insertedId });
  const pendingLoan = (await request(a, 'POST', second, loan, 201)).result.movements[0];
  await request(b, 'POST', second + '/' + pendingLoan._id + '/decision', { revision: 1, decision: 'receive' }, 200);
  const { insertedId: disposalId } = await db.collection('disposalrequests').insertOne({
    equipmentId: assetId, activeEquipmentId: assetId, equipmentCode: 'TS-2', equipmentName: 'Máy quét',
    department: A, status: 'TGĐ phê duyệt', reason: 'Chờ xử lý',
  });
  await db.collection('equipment').updateOne({ _id: assetId }, { $set: { workflowReservation: { type: 'DISPOSAL', workflowId: disposalId } } });
  const blocked = await request(hcth, 'PUT', '/inventory/disposals/' + disposalId, {
    status: 'Đã thanh lý',
    execution: { method: 'Tiêu hủy', reference: 'BB-TH-01', recipient: 'Đơn vị xử lý', performedOn: '2025-01-05' },
  }, 409);
  assert.match(blocked.result.message, /giao nhận/);
  const returnBeforeDisposal = (await request(b, 'POST', second, {
    kind: 'return', revision: 2, reference: 'TRA-3', effectiveOn: '2025-01-05',
  }, 201)).result.movements.at(-1);
  await request(a, 'POST', second + '/' + returnBeforeDisposal._id + '/decision', { revision: 3, decision: 'receive' }, 200);

  await t.test('a merger batch holds all selected assets atomically, allows partial receipt and preserves signed records', async () => {
    const successor = 'Văn phòng Cảng - Đơn vị kế thừa';
    const receiver = await account('successor', 'USER', successor);
    const destinations = (await request(hcth, 'GET', list + '/destinations', undefined, 200)).result;
    assert.ok(destinations.includes(successor));
    const entries = [{ code: 'BATCH-A', department: A }, { code: 'BATCH-B', department: B }];
    await db.collection('equipment').insertMany(entries.map(row => ({ ...row, name: 'Ghế', status: 'Tốt' })));
    const inventory = db.collection('inventoryaudits');
    const { insertedId: reportId } = await inventory.insertOne({
      status: 'Hoàn tất', department: A, title: 'Kỳ đã ký', items: [{ department: A, equipmentCode: 'BATCH-A' }],
    });
    const signed = await inventory.findOne({ _id: reportId });
    const items = entries.map(row => ({ code: row.code, fromDepartment: row.department, revision: 0 }));
    const batch = { purpose: 'merger', effectiveOn: '2025-01-10', toDepartment: successor, reference: 'QĐ-SN-01', items };
    const create = (actor, body, status) => request(actor, 'POST', list + '/batches/transfers', body, status);
    await create(a, batch, 403);
    await create(admin, batch, 403);
    await create(hcth, { ...batch, toDepartment: 'Đơn vị không có người nhận' }, 409);
    await create(hcth, { ...batch, items: [items[0], items[0]] }, 400);
    await create(hcth, { ...batch, items: [items[0], { ...items[1], revision: 2 }] }, 409);
    assert.equal(await db.collection('equipment').countDocuments({ code: { $in: items.map(i => i.code) }, assetMovements: { $exists: true } }), 0);
    const { batchId } = (await create(hcth, batch, 201)).result;
    const receive = (actor, selection, status) => request(actor, 'POST', list + '/batches/' + batchId + '/receive', { items: selection }, status);
    const confirm = items.map(item => ({ ...item, revision: 1 }));
    assert.equal((await db.collection('equipment').findOne({ code: items[1].code })).department, B);
    await receive(hcth, confirm, 403);
    await receive(a, confirm, 404);
    await receive(receiver, [confirm[0], { ...confirm[1], revision: 0 }], 409);
    assert.equal((await db.collection('equipment').findOne({ code: items[0].code })).department, A);
    await receive(receiver, [confirm[1]], 200);
    assert.equal((await db.collection('equipment').findOne({ code: items[0].code })).department, A);
    assert.equal((await db.collection('equipment').findOne({ code: items[1].code })).department, successor);
    await receive(receiver, [confirm[1]], 409);
    await receive(receiver, [confirm[0]], 200);
    assert.equal((await db.collection('equipment').findOne({ code: items[0].code })).department, successor);
    const afterMerger = (await request(hcth, 'GET', list + '/BATCH-A/as-of?date=2025-01-10', undefined, 200)).result;
    assert.equal(afterMerger.custody.holder, successor);
    const predecessorView = (await request(a, 'GET', list, undefined, 200)).result.filter(row => row.code.startsWith('BATCH'));
    assert.deepEqual(predecessorView.map(row => row.code), ['BATCH-A']);
    assert.equal(predecessorView[0].movements[0].batchId, batchId);
    assert.equal(predecessorView[0].movements[0].fromDepartment, A);
    assert.deepEqual(await inventory.findOne({ _id: reportId }), signed);
  });

  await t.test('signed room counts retain their quantities while moving four chairs across the two count times', async () => {
    const ago = hours => new Date(Date.now() - hours * 3600000);
    const cutoff = ago(5), early = ago(4), crossing = ago(3), late = ago(2), recorded = ago(1);
    const campaignId = new mongoose.Types.ObjectId();
    const inputs = [{ department: A, code: 'REC-A', raw: 10 }, { department: B, code: 'REC-B', raw: 9 }];
    const reports = inputs.map(({ department, code, raw }) => ({
      _id: new mongoose.Types.ObjectId(), campaignId, title: 'Ghế', period: 'QAR', department, status: 'Hoàn tất',
      inventoryMode: 'quantity', completedDate: recorded, revision: 4,
      items: [{ equipmentCode: code, equipmentName: 'Ghế', department, countPolicy: 'group' }],
      productCounts: [{ key: createHash('sha256').update(JSON.stringify([code])).digest('hex'), equipmentCodes: [code],
        actualQuantity: raw, checkedAt: recorded, checkedBy: 'counter' }],
    }));
    await db.collection('inventoryaudits').insertMany(reports);
    await db.collection('inventorycampaigns').insertOne({
      _id: campaignId, title: 'Đối chiếu', period: 'QAR', openedAt: cutoff, openedBy: 'office', rooms: reports.map(row =>
        ({ _id: new mongoose.Types.ObjectId(), reportId: row._id, department: row.department, location: row.department, visitedAt: recorded })),
    });
    const endpoint = '/inventory/campaigns/' + campaignId;
    const rec = endpoint + '/reconciliation';
    const write = async (path, body, status) => (await request(hcth, 'POST', rec + path, body, status)).result;
    await request(a, 'GET', rec, undefined, 403);
    const notice = await write('/notices', { revision: 0, description: 'Ghế phòng An toàn chuyển sang Kỹ thuật lúc hai tổ đi đếm' }, 200);
    const caseKey = notice.cases[0].key;
    const src = notice.options.find(row => row.department === A).key, dst = notice.options.find(row => row.department === B).key;
    const entry = { caseKey, reference: 'BB-GHE', line: '1', quantity: 4, evidence: 'Số phiếu và giờ kiểm trên hai biên bản gốc', movedAt: crossing.toISOString(),
      source: { key: src, countedAt: early.toISOString() }, destination: { key: dst, countedAt: late.toISOString() }, revision: 1 };
    await write('/entries', { ...entry, quantity: 20 }, 409);
    const corrected = await write('/entries', entry, 200);
    assert.deepEqual(corrected.totals.map(r => [r.raw, r.delta, r.atCutoff]), [[10, 0, 10], [9, -4, 5]]);
    await write('/entries', { ...entry, revision: 2 }, 409);
    await write('/reviews', { revision: 2, caseKey, outcome: 'unaffected', evidence: 'Chiếu lại phiếu' }, 409);
    const close = { owner: 'HCTH', dueDate: '2099-12-31' };
    const unresolved = await request(hcth, 'POST', endpoint + '/close', close, 409);
    assert.match(unresolved.result.message, /biến động/);
    await write('/reviews', { revision: 2, caseKey, outcome: 'adjusted', evidence: 'Đủ bốn chiếc trên phiếu giao' }, 200);
    await write('/entries/' + corrected.entries[0]._id + '/void', { revision: 3, reason: 'Đính chính số dòng trên phiếu' }, 200);
    const renewed = await write('/entries', { ...entry, revision: 4, line: '1.1' }, 200);
    assert.equal(renewed.cases[0].review, undefined);
    await write('/reviews', { revision: 5, caseKey, outcome: 'adjusted', evidence: 'Đã đối chiếu mục 1.1' }, 200);
    await request(hcth, 'POST', endpoint + '/close', close, 200);
    await write('/notices', { revision: 6, description: 'Sửa bản đã ký' }, 409);
    for (const row of reports) assert.deepEqual(await db.collection('inventoryaudits').findOne({ _id: row._id }), row);

    // A late receipt must be discoverable without changing the frozen closing appendix.
    const day = (await import('../helpers/assetMovement.js')).companyDay(crossing);
    await db.collection('equipment').insertOne({ code: 'REC-A', department: A, name: 'Ghế', status: 'Tốt' });
    const route = list + '/REC-A';
    const transfer = (await request(hcth, 'POST', route, { kind: 'transfer', toDepartment: B, effectiveOn: day, reference: 'PHIEU-MUON', revision: 0 }, 201)).result;
    await request(b, 'POST', route + '/' + transfer.movements[0]._id + '/decision', { decision: 'receive', revision: 1 }, 200);
    const frozen = (await request(hcth, 'GET', rec, undefined, 200)).result;
    assert.equal(frozen.cases.length, 1);
    assert.equal(frozen.late[0].reference, 'PHIEU-MUON');
    assert.deepEqual(frozen.totals, renewed.totals);

    const otherId = new mongoose.Types.ObjectId();
    const otherReport = { ...reports[0], _id: new mongoose.Types.ObjectId(), campaignId: otherId, period: 'QAR-2',
      items: [{ equipmentCode: 'RACE', equipmentName: 'Ghế', department: A, countPolicy: 'group' }],
      productCounts: [{ ...reports[0].productCounts[0], equipmentCodes: ['RACE'], key: createHash('sha256').update('["RACE"]').digest('hex') }] };
    await db.collection('inventoryaudits').insertOne(otherReport);
    await db.collection('inventorycampaigns').insertOne({ _id: otherId, title: 'Kỳ đồng thời', period: 'QAR-2', openedAt: cutoff, openedBy: 'office',
      rooms: [{ _id: new mongoose.Types.ObjectId(), department: A, location: A, reportId: otherReport._id, visitedAt: recorded }] });
    await db.collection('equipment').insertOne({ code: 'RACE', department: A, name: 'Ghế', status: 'Tốt' });
    const race = (await request(a, 'POST', list + '/RACE', { kind: 'loan', toDepartment: B, effectiveOn: day, reference: 'RACE-PHIEU', revision: 0 }, 201)).result;
    const raceCampaign = '/inventory/campaigns/' + otherId;
    const [closing] = await Promise.all([
      request(hcth, 'POST', raceCampaign + '/close', close),
      request(b, 'POST', list + '/RACE/' + race.movements[0]._id + '/decision', { decision: 'receive', revision: 1 }, 200),
    ]);
    const afterRace = (await request(hcth, 'GET', raceCampaign + '/reconciliation', undefined, 200)).result;
    if (closing.status === 200) assert.ok(afterRace.late.some(row => row.reference === 'RACE-PHIEU'));
    else {
      assert.equal(closing.status, 409);
      assert.ok(afterRace.cases.some(row => row.description.includes('RACE-PHIEU') && !row.review));
    }
  });
});
