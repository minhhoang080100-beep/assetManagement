import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { devNull } from 'node:os';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { buildIsolatedE2eMongoTarget } from '../helpers/databaseSafety.js';

test('company inventory signs fixed department reports and preserves the quantity exception after follow-up', {
  skip: !process.env.TEST_MONGODB_URI && 'Requires a disposable local replica set',
}, async t => {
  const { uri, dbName } = buildIsolatedE2eMongoTarget({ testUri: process.env.TEST_MONGODB_URI });
  Object.assign(process.env, { MONGODB_URI: uri, JWT_SECRET: randomBytes(32).toString('hex'), NODE_ENV: 'test',
    DOTENV_CONFIG_PATH: devNull, PORT: '0', RELEASE_MAINTENANCE_MODE: 'false', RELEASE_ADMIN_PILOT: 'false', AUDIT_STORAGE: 'mongodb', UPLOAD_STORAGE: 'gridfs' });
  const { startServer } = await import('../server.js');
  const { stopAuditReliability } = await import('../helpers/auditReliability.js');
  const client = await mongoose.mongo.MongoClient.connect(uri);
  const db = client.db(dbName);
  let owns = false, server;
  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    await stopAuditReliability({ replay: false });
    await mongoose.disconnect();
    if (owns) await db.dropDatabase();
    await client.close();
  });
  assert.equal(await db.listCollections().hasNext(), false);
  await db.createCollection('auditoutboxes');
  owns = true;
  server = await startServer({ host: '127.0.0.1' });
  const office = 'Bến Thủy - Hội trường', accounts = 'Văn phòng Cảng - Phòng Tài chính kế toán';
  async function identity(username, role, department) {
    const { insertedId } = await db.collection('users').insertOne({ username, role, department, fullName: username, isActive: true,
      mustChangePassword: false, passwordVersion: 1 });
    return jwt.sign({ id: insertedId, passwordVersion: 1 }, process.env.JWT_SECRET);
  }
  const hcth = await identity('hcth', 'HCTH', 'Văn phòng Cảng - Phòng Hành chính tổng hợp');
  const user = await identity('unit', 'USER', office);
  const finance = await identity('accounting', 'USER', accounts);
  const director = await identity('director', 'DIRECTOR', 'Ban điều hành');
  async function request(token, method, url, body, status) {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/' + url, { method,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const data = await response.json();
    assert.equal(response.status, status, method + ' ' + url + ' · ' + JSON.stringify(data).slice(0, 420));
    return data;
  }
  const inv = 'inventory/';
  const code = 'BT.HT-NT.24-010';
  const { insertedId: equipmentId } = await db.collection('equipment').insertOne({ code, name: 'Ghế mẫu', department: office, status: 'Tốt', history: [] });
  await t.test('a successor department can start and sign an empty-room count before its first asset handover', async () => {
    const successor = 'Bến Thủy - Phòng điều hành sau sáp nhập';
    const dormant = 'Đơn vị cũ đã ngừng hoạt động';
    const successorUser = await identity('successor', 'MANAGER', successor);
    await identity('former', 'USER', dormant);
    await db.collection('users').updateOne({ username: 'former' }, { $set: { isActive: false } });
    const departments = await request(hcth, 'GET', inv + 'departments', undefined, 200);
    assert.ok(departments.includes(successor));
    assert.ok(!departments.includes(dormant));
    assert.deepEqual(await request(user, 'GET', inv + 'departments', undefined, 200), [office]);
    assert.deepEqual(await request(successorUser, 'GET', inv + 'departments', undefined, 200), [successor]);
    const scope = { period: 'T1-sáp nhập', title: 'Kiểm phòng mới', department: successor };
    await request(hcth, 'POST', inv + 'audits', { ...scope, department: dormant }, 400);
    const standalone = await request(hcth, 'POST', inv + 'audits', scope, 201);
    assert.equal(standalone.items.length, 0);
    const campaign = { period: 'T2-sáp nhập', title: scope.title, rooms: [{ department: successor, location: 'Phòng mới' }] };
    await request(hcth, 'POST', inv + 'campaigns', { ...campaign, rooms: [{ department: dormant, location: 'Phòng cũ' }] }, 409);
    const opened = await request(hcth, 'POST', inv + 'campaigns', campaign, 201);
    assert.equal(opened.scope, 'selected');
    const reportPath = inv + 'audits/' + opened.rooms[0].reportId;
    assert.equal((await request(successorUser, 'GET', reportPath, undefined, 200)).items.length, 0);
    await request(user, 'GET', reportPath, undefined, 404);
    const seen = await request(hcth, 'PUT', reportPath + '/room-visit', { expectedRevision: 0, location: 'Phòng mới' }, 200);
    await request(hcth, 'PUT', reportPath, { status: 'Hoàn tất', expectedRevision: seen.revision }, 200);
    const closed = await request(hcth, 'POST', inv + 'campaigns/' + opened._id + '/close', {}, 200);
    assert.equal(closed.closedBy, 'hcth');
  });
  await t.test('company coverage without a location directory records the external room list, even when all units are selected', async () => {
    const units = await request(hcth, 'GET', inv + 'departments', undefined, 200);
    const input = { period: 'Căn cứ 01', title: 'Kiểm toàn bộ', scope: 'company',
      rooms: units.map(department => ({ department, location: department })) };
    await request(hcth, 'POST', inv + 'campaigns', input, 409);
    await request(hcth, 'POST', inv + 'campaigns', { ...input, roomListReference: '   ' }, 400);
    const reference = 'DS phòng và kho HCTH ngày 10/12/2026';
    const row = await request(hcth, 'POST', inv + 'campaigns', { ...input, roomListReference: ' ' + reference + ' ' }, 201);
    assert.deepEqual(row.coverage.locations, []);
    assert.equal(row.coverage.roomListReference, reference);
  });
  await t.test('company scope covers every department and registered physical location at the opening cutoff', async () => {
    const url = inv + 'campaigns';
    const receiving = 'Đơn vị có tài sản chưa có tài khoản';
    await db.collection('equipment').insertOne({ code: 'QA-CUT-OFF', name: 'Tủ', department: receiving });
    const registry = 'equipments/locations/directory';
    const register = id => request(hcth, 'POST', registry, { id, site: 'Cửa Lò', room: id, reference: 'Hồ sơ phòng',
      effectiveOn: '2020-01-01', active: true }, 201);
    const warehouse = await register('KHO-X');
    const garage = await register('NHA-XE');
    const expected = await request(hcth, 'GET', inv + 'departments', undefined, 200);
    assert.ok(expected.includes(receiving));
    const input = { period: 'Phạm vi 01', title: 'Kiểm kho toàn công ty', scope: 'company',
      rooms: [{ department: accounts, location: warehouse.label, locationId: warehouse.id }] };
    await request(hcth, 'POST', url, input, 409);
    const units = expected.filter(name => name !== accounts).map(key => ({ kind: 'department', key, reason: 'Kiểm riêng theo quyết định 02' }));
    await request(hcth, 'POST', url, { ...input, exclusions: units }, 409);
    const exclusions = [...units, { kind: 'location', key: garage.id, reason: 'Nhà xe đang bàn giao theo biên bản 03' }];
    await request(hcth, 'POST', url, { ...input, exclusions: [...exclusions, units[0]] }, 409);
    await request(hcth, 'POST', url, { ...input, exclusions: [...exclusions, { kind: 'location', key: warehouse.id, reason: 'Trùng địa điểm' }] }, 409);
    const company = await request(hcth, 'POST', url, { ...input, exclusions }, 201);
    assert.deepEqual(company.coverage.departments, expected);
    assert.deepEqual(company.coverage.exclusions, exclusions);
    assert.deepEqual(company.coverage.locations.map(l => l.id).sort(), [warehouse.id, garage.id].sort());
    // Later registered rooms and accounts do not change an earlier equipment cutoff.
    await register('PHONG-SAU-MOC');
    await identity('new-unit-later', 'MANAGER', 'Phòng được lập sau ngày mở kỳ');
    const report = inv + 'audits/' + company.rooms[0].reportId;
    const seen = await request(hcth, 'PUT', report + '/room-visit', { expectedRevision: 0, location: warehouse.label }, 200);
    await request(hcth, 'PUT', report, { status: 'Hoàn tất', expectedRevision: seen.revision }, 200);
    const before = await request(hcth, 'GET', url + '/' + company._id + '/close-preview', undefined, 200);
    const signed = await request(hcth, 'POST', url + '/' + company._id + '/close', { basis: before.basis }, 200);
    assert.deepEqual(signed.coverage, company.coverage);
    assert.deepEqual(await request(hcth, 'GET', url + '/' + company._id + '/close-preview', undefined, 200), before);
  });
  await t.test('create, count zero, sign with accountable owner, resolve without rewriting signed counts', async () => {
    const path = inv + 'campaigns';
    const input = { period: '2026-12', title: 'Kiểm cuối năm', rooms: [{ department: office, location: 'Bến Thủy tầng 2' }] };
    await request(user, 'GET', path, undefined, 403);
    await request(user, 'POST', path, input, 403);
    const row = await request(hcth, 'POST', path, input, 201);
    await request(hcth, 'POST', path, input, 409);
    const reportPath = inv + 'audits/' + row.rooms[0].reportId;
    const audit = await request(hcth, 'GET', reportPath, undefined, 200);
    assert.equal(audit.campaignId, row._id);
    assert.equal(audit.items[0].countPolicy, 'group');
    await request(hcth, 'POST', path + '/' + row._id + '/close', {}, 409);
    await request(hcth, 'POST', path + '/' + row._id + '/rooms/' + row.rooms[0]._id + '/visit', {}, 200);
    const counted = await request(hcth, 'PUT', reportPath + '/product-groups/' + audit.productGroups[0].key + '/count',
      { expectedRevision: audit.revision, actualQuantity: 0 }, 200);
    await request(hcth, 'PUT', reportPath, { status: 'Hoàn tất', expectedRevision: counted.revision }, 200);
    await request(hcth, 'POST', path + '/' + row._id + '/close', {}, 409);
    const closed = await request(hcth, 'POST', path + '/' + row._id + '/close', { owner: 'HCTH', dueDate: '2090-12-12' }, 200);
    assert.equal(closed.closedBy, 'hcth');
    assert.equal(closed.followups.length, 1);
    const follow = closed.followups[0];
    assert.match(follow.subject, /chưa có dòng sổ.*-1/);
    const resolved = await request(hcth, 'POST', path + '/' + row._id + '/followups/' + follow._id + '/resolve',
      { resolution: 'Đã đối chiếu phiếu giao 01' }, 200);
    assert.equal(resolved.followups[0].owner, follow.owner);
    assert.equal(resolved.followups[0].resolvedBy, 'hcth');
    assert.equal((await request(hcth, 'GET', reportPath, undefined, 200)).productGroups[0].count.actualQuantity, 0);
    await request(director, 'GET', 'asset-tracking', undefined, 200);
    await request(user, 'GET', 'asset-tracking', undefined, 403);
  });
  await t.test('untagged field report, HCTH inspection, signed execution, accounting receipt, then write-off', async () => {
    const fieldPath = inv + 'observations', disposalPath = inv + 'disposals';
    const row = await request(user, 'POST', fieldPath, { equipmentName: 'Ghế', location: office, quantity: 1, reason: 'Gãy chân' }, 201);
    assert.equal((await request(finance, 'GET', fieldPath, undefined, 200)).length, 0);
    const review = { outcome: 'Trình thanh lý', review: 'Đã đối chiếu chân ghế và nhãn', technicalOpinion: 'Không thể sửa' };
    await request(user, 'POST', fieldPath + '/' + row._id + '/review', review, 403);
    await request(hcth, 'POST', fieldPath + '/' + row._id + '/review', review, 200);
    const entry = await request(hcth, 'POST', disposalPath, { observationId: row._id, equipmentId, reason: review.review }, 201);
    const url = disposalPath + '/' + entry._id;
    await request(director, 'PUT', url, { status: 'TGĐ phê duyệt' }, 400);
    await request(director, 'PUT', url, { status: 'TGĐ phê duyệt', decisionReference: 'QĐ-01' }, 200);
    await request(hcth, 'PUT', url, { status: 'Đã thanh lý' }, 400);
    assert.equal((await db.collection('equipment').findOne({ code })).status, 'Tốt');
    const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date());
    await request(hcth, 'PUT', url, { status: 'Đã thanh lý', execution: { method: 'Tiêu hủy', reference: 'BB-01', recipient: 'Tổ xử lý', performedOn: day } }, 200);
    const writeoff = { reference: 'KT-01', effectiveOn: day };
    await request(finance, 'POST', url + '/write-off', writeoff, 409);
    await request(hcth, 'POST', url + '/handoff', { accountingDepartment: accounts, signedReference: 'BB-01', hcthLocation: 'Hộp 1', signedCopyHandedOver: true }, 200);
    await request(finance, 'POST', url + '/receipt', { accountingLocation: 'Tủ 1', signedCopyReceived: true }, 200);
    await request(user, 'POST', url + '/write-off', writeoff, 403);
    await request(finance, 'POST', url + '/write-off', writeoff, 200);
    await request(finance, 'POST', url + '/write-off', writeoff, 409);
    assert.equal((await request(user, 'GET', fieldPath, undefined, 200))[0].disposalIds[0].status, 'Đã thanh lý');
    await request(hcth, 'DELETE', 'equipments/' + code, undefined, 200);
    const archived = await request(user, 'GET', 'equipments/' + code, undefined, 200);
    assert.ok(archived.archivedAt);
    assert.equal(archived.disposalReceipt.execution.reference, 'BB-01');
    assert.ok(archived.disposalReceipt.writeOff.recordedAt);
    await request(finance, 'GET', 'equipments/' + code, undefined, 403);
  });
});
