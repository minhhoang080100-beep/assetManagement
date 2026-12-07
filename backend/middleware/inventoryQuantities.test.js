import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { devNull } from 'node:os';
import test from 'node:test';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { buildIsolatedE2eMongoTarget } from '../helpers/databaseSafety.js';

test('accounting and physical inventory quantities are reconciled within a single report scope', {
  skip: !process.env.TEST_MONGODB_URI && 'Requires a disposable MongoDB replica set',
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
  const api = 'http://127.0.0.1:' + server.address().port + '/api/inventory/audits';
  const department = 'Cửa Lò - Phòng Kỹ thuật';
  async function account(username, role, unit, fullName) {
    const { insertedId } = await db.collection('users').insertOne({
      username, role, department: unit, fullName, isNamedAccount: role === 'USER',
      isActive: true, mustChangePassword: false, passwordVersion: 1,
    });
    return { id: String(insertedId), token: jwt.sign({ id: insertedId, passwordVersion: 1 }, process.env.JWT_SECRET) };
  }
  const office = await account('office_qa', 'HCTH', 'Phòng HCTH', 'HCTH');
  const counter = await account('counter_qa', 'USER', 'Đơn vị hỗ trợ', 'Người thực kiểm');
  const reader = await account('reader_qa', 'USER', department, 'Người xem cùng đơn vị');
  async function request(actor, method, path, body, status) {
    const response = await fetch(api + path, {
      method, headers: { Authorization: 'Bearer ' + actor.token, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, status, method + ' ' + path + ' ' + (data.message || ''));
    return data;
  }
  const bulk = { reference: 'SỔ-01', name: 'Ghế', unit: 'cái', mode: 'bulk', bookQuantity: 4 };
  const byRef = (report, ref) => report.quantityLines.find(line => line.reference === ref);
  const comparison = line => [line.actualQuantity, line.surplus, line.shortage];
  const newReport = (unit, period) => request(office, 'POST', '', { department: unit, period, title: 'Đối chiếu ' + period }, 201);
  await t.test('book-only department preserves partial and true zero, unknown book and archived figures', async () => {
    let report = await newReport(department, '2026-A');
    assert.equal(report.items.length, 0);
    const path = '/' + report._id;
    const lines = path + '/quantity-lines';
    const write = (actor, method, endpoint, data, status) =>
      request(actor, method, endpoint, { expectedRevision: report.revision, ...data }, status);
    const close = status => write(office, 'PUT', path, { status: 'Hoàn tất' }, status);
    await close(409);
    await write(reader, 'POST', lines, bulk, 403);
    report = await write(office, 'POST', lines, bulk, 201);
    const first = byRef(report, bulk.reference);
    const firstPath = lines + '/' + first._id;
    assert.deepEqual(comparison(first), [null, null, null]);
    await write(office, 'POST', lines, bulk, 409);
    await write(office, 'POST', lines, { ...bulk, reference: 'BAD', bookQuantity: -1 }, 400);
    await write(office, 'POST', lines + '/import', { lines: [{ ...bulk, reference: 'PARTIAL' }, bulk] }, 409);
    const unchanged = await request(office, 'GET', path, undefined, 200);
    assert.equal(unchanged.quantityLines.length, 1);
    assert.equal(unchanged.revision, report.revision);
    report = await write(office, 'POST', lines + '/import', {
      lines: [{ ...bulk, reference: 'SỔ-02', bookQuantity: null }, { ...bulk, reference: 'SỔ-03', bookQuantity: 0 }],
    }, 201);
    await write(reader, 'PUT', firstPath + '/count', { countedQuantity: 1, confirmed: false }, 403);
    report = await write(office, 'PUT', path + '/counters', {
      counters: [{ userId: counter.id, identityVersion: 0 }], reason: 'Đếm ghế tại chỗ',
    }, 200);
    await write(counter, 'PUT', firstPath, bulk, 403);
    await write(counter, 'POST', firstPath + '/remove', {}, 403);
    for (const countedQuantity of [null, -1, 0.5]) {
      await write(counter, 'PUT', firstPath + '/count', { countedQuantity, confirmed: true }, 400);
    }
    await write(counter, 'PUT', firstPath + '/count', { countedQuantity: 2, confirmed: true, inspectorName: 'Khác' }, 403);
    report = await write(counter, 'PUT', firstPath + '/count', { countedQuantity: 2, confirmed: false }, 200);
    assert.deepEqual(comparison(byRef(report, bulk.reference)), [2, null, null]);
    await close(409);
    report = await write(counter, 'PUT', firstPath + '/count', { countedQuantity: 0, confirmed: true }, 200);
    assert.deepEqual(comparison(byRef(report, bulk.reference)), [0, 0, 4]);
    assert.equal(byRef(report, bulk.reference).inspectorName, 'Người thực kiểm');
    await write(counter, 'PUT', firstPath + '/count', { countedQuantity: 4, confirmed: true, expectedRevision: report.revision - 1 }, 409);
    for (const [ref, qty] of [['SỔ-02', 7], ['SỔ-03', 3]]) {
      report = await write(office, 'PUT', lines + '/' + byRef(report, ref)._id + '/count',
        { countedQuantity: qty, confirmed: true, inspectorName: 'Người kiểm hiện trường' }, 200);
    }
    assert.deepEqual(comparison(byRef(report, 'SỔ-02')), [7, null, null]);
    assert.deepEqual(comparison(byRef(report, 'SỔ-03')), [3, 3, 0]);
    report = await close(200);
    assert.equal(report.status, 'Hoàn tất');
    await write(office, 'PUT', firstPath + '/count', { countedQuantity: 4, confirmed: true, inspectorName: 'Người kiểm' }, 409);
    await write(office, 'POST', firstPath + '/remove', {}, 409);
    assert.equal(await db.collection('equipment').countDocuments(), 0);
    const archived = await request(reader, 'GET', path, undefined, 200);
    assert.deepEqual(comparison(byRef(archived, bulk.reference)), [0, 0, 4]);
    const events = await db.collection('auditlogs').find({ entityId: report._id, user: 'counter_qa' }).toArray();
    assert.ok(events.some(event => event.details.includes(bulk.reference)));

    const recount = { department, period: report.period, title: 'Kiểm kê lại số lượng', recountOf: report._id };
    await request(office, 'POST', '', { ...recount, department: 'Bến Thủy - Phòng Kỹ thuật' }, 409);
    await request(office, 'POST', '', { ...recount, period: '2027-A' }, 409);
    await request(office, 'POST', '', { ...recount,
      items: [{ equipmentCode: 'KHÁC', equipmentName: 'Sổ không có mã này', department, actualStatus: 'Tốt' }],
    }, 409);
    const fresh = await request(office, 'POST', '', recount, 201);
    assert.notEqual(fresh._id, archived._id);
    assert.equal(fresh.recountOf, archived._id);
    assert.equal(fresh.status, 'Đang kiểm kê');
    assert.deepEqual(fresh.items, []);
    assert.deepEqual(fresh.quantityLines, []);
    assert.deepEqual(fresh.counters, []);
    const retry = await request(office, 'POST', '', recount, 200);
    assert.equal(retry._id, fresh._id);
    assert.equal(retry.creationOutcome, 'existing');
    const signed = await request(office, 'GET', path, undefined, 200);
    assert.equal(signed.status, 'Hoàn tất');
    assert.deepEqual(signed.quantityLines, archived.quantityLines);
  });

  await t.test('coded physical quantity follows linked observations, never duplicate codes or extra discoveries', async () => {
    await db.collection('equipment').insertMany(['T-01', 'T-02'].map(code => ({
      code, name: 'Máy in', department, status: 'Tốt', condition: 100,
    })));
    let report = await newReport(department, '2026-B');
    const path = '/' + report._id;
    const lines = path + '/quantity-lines';
    const write = (method, endpoint, data, status) => request(office, method, endpoint, { expectedRevision: report.revision, ...data }, status);
    const inspectorName = 'Người kiểm tại kho';
    report = await write('POST', path + '/extras', { equipmentName: 'Máy in ngoài sổ', note: 'Kiểm tại kho', inspectorName }, 201);
    const extraId = report.extras[0]._id;
    const coded = { ...bulk, mode: 'coded', equipmentCodes: ['T-01', 'T-02'], extraIds: [extraId] };
    await write('POST', lines, { ...bulk, equipmentCodes: ['T-01'] }, 400);
    await write('POST', lines, { ...coded, equipmentCodes: ['KHÔNG THUỘC BIÊN BẢN'] }, 400);
    report = await write('POST', lines, coded, 201);
    const linePath = lines + '/' + byRef(report, bulk.reference)._id;
    const confirm = { confirmed: true, inspectorName: 'Người xác nhận đếm', note: 'Đã đối chiếu bằng danh sách theo mã' };
    assert.deepEqual(comparison(byRef(report, bulk.reference)), [1, null, null]);
    await write('PUT', linePath + '/count', confirm, 409);
    await write('PUT', linePath + '/count', { ...confirm, countedQuantity: 20 }, 400);
    await write('POST', lines, { ...coded, reference: 'TRÙNG MÃ', extraIds: [] }, 409);
    await write('POST', lines, { ...coded, reference: 'TRÙNG NGOÀI SỔ', equipmentCodes: [] }, 409);
    report = await write('PATCH', path + '/items/T-01', {
      presence: 'found', actualStatus: 'Tốt', condition: 85, recommendation: 'Không', inspectorName,
    }, 200);
    report = await write('PATCH', path + '/items/T-02', { presence: 'missing', note: 'Đã đối chiếu tại kho', inspectorName }, 200);
    report = await write('PUT', linePath + '/count', confirm, 200);
    assert.deepEqual(comparison(byRef(report, bulk.reference)), [2, 0, 2]);
    report = await write('PATCH', path + '/items/T-01', { presence: 'missing', note: 'Đối chiếu lại', inspectorName }, 200);
    const reopened = byRef(report, bulk.reference);
    assert.equal(reopened.confirmed, false);
    assert.deepEqual(comparison(reopened), [1, null, null]);
    assert.ok(!reopened.inspectorName && !reopened.checkedBy && !reopened.note && !reopened.checkedAt);
    const logs = await db.collection('auditlogs').find({ entityId: report._id, user: 'office_qa' }).toArray();
    assert.ok(logs.some(({ details }) => [reopened._id, 'T-01', confirm.inspectorName, confirm.note].every(s => details.includes(s))));
    report = await write('PUT', linePath + '/count', confirm, 200);
    report = await write('POST', path + '/extras/' + extraId + '/remove', {}, 200);
    assert.equal(byRef(report, bulk.reference).confirmed, false);
    assert.deepEqual(byRef(report, bulk.reference).extraIds, []);
    assert.deepEqual(comparison(byRef(report, bulk.reference)), [0, null, null]);
    report = await write('PUT', linePath + '/count', confirm, 200);
    assert.deepEqual(comparison(byRef(report, bulk.reference)), [0, 0, 4]);
    report = await write('PUT', linePath, { ...coded, bookQuantity: 5, extraIds: [] }, 200);
    assert.equal(byRef(report, bulk.reference).confirmed, false);
    report = await write('POST', linePath + '/remove', {}, 200);
    assert.equal(report.quantityLines?.length || 0, 0);
    report = await write('PUT', path, { status: 'Hoàn tất' }, 200);
    assert.equal(report.status, 'Hoàn tất', 'a report without accounting lines retains the standard close workflow');
  });

  await t.test('selected reports reconcile only their snapshot, legacy and mixed scopes remain readable', async () => {
    const unit = 'Bến Thủy - Phòng Kỹ thuật';
    const selected = { equipmentCode: 'S-1', equipmentName: 'Máy tính', department: unit, actualStatus: 'Tốt' };
    await db.collection('equipment').insertMany(['S-1', 'S-2'].map(code => ({
      code, name: selected.equipmentName, department: unit, status: 'Tốt', condition: 100,
    })));
    let report = await request(office, 'POST', '', { department: unit, period: '2026-C', title: 'Theo danh sách', items: [selected] }, 201);
    const path = '/' + report._id;
    const lines = path + '/quantity-lines';
    const coded = { ...bulk, mode: 'coded' };
    const add = (line, status) => request(office, 'POST', lines, { ...line, expectedRevision: report.revision }, status);
    await add(bulk, 400);
    await add(coded, 400);
    await add({ ...coded, equipmentCodes: ['S-2'] }, 400);
    report = await add({ ...coded, equipmentCodes: ['S-1'] }, 201);
    const fresh = byRef(report, bulk.reference);
    assert.deepEqual(comparison(fresh), [null, null, null]);

    const edit = reference => fetch(api + lines + '/' + fresh._id, {
      method: 'PUT', headers: { Authorization: 'Bearer ' + office.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...coded, reference, equipmentCodes: ['S-1'], expectedRevision: report.revision }),
    });
    const responses = await Promise.all([edit('SỔ-A'), edit('SỔ-B')]);
    assert.deepEqual(responses.map(r => r.status).sort(), [200, 409], 'only one edit can commit for the same revision');
    const stored = await request(office, 'GET', path, undefined, 200);
    assert.equal(stored.revision, report.revision + 1);
    assert.equal(stored.quantityLines.length, 1);
    assert.ok(['SỔ-A', 'SỔ-B'].includes(stored.quantityLines[0].reference));

    for (const scope of [{}, { creationScope: 'selection', items: [{ ...selected, department: 'Đơn vị khác' }] }]) {
      const { insertedId } = await db.collection('inventoryaudits').insertOne({
        title: 'Hồ sơ trước chuyển đổi', period: '2024', department: unit, status: 'Đang kiểm kê',
        createdBy: office.id, revision: 0, items: [selected], ...scope,
      });
      const historical = await request(office, 'GET', '/' + insertedId, undefined, 200);
      assert.equal(historical.items.length, 1);
      assert.equal(historical.quantityLines?.length || 0, 0);
      await request(office, 'POST', '/' + insertedId + '/quantity-lines',
        { ...coded, equipmentCodes: ['S-1'], expectedRevision: 0 }, 409);
    }
  });

  await t.test('an import of 1001 is rejected atomically and 1000 is accepted in one revision', async () => {
    const report = await newReport(department, '2026-D');
    const path = '/' + report._id;
    const rows = Array.from({ length: 1001 }, (_, i) => ({ ...bulk, reference: 'LO-' + i }));
    const save = (lines, status) => request(office, 'POST', path + '/quantity-lines/import', {
      lines, expectedRevision: report.revision,
    }, status);
    await save(rows, 400);
    const afterFailure = await request(office, 'GET', path, undefined, 200);
    assert.equal(afterFailure.revision, report.revision);
    assert.equal(afterFailure.quantityLines.length, 0);
    const accepted = await save(rows.slice(0, 1000), 201);
    assert.equal(accepted.revision, report.revision + 1);
    assert.equal(accepted.quantityLines.length, 1000);
    assert.equal(accepted.quantityLines[999].reference, rows[999].reference);
    assert.ok(accepted.quantityLines.every(line => line.confirmed === false && line.actualQuantity === null));
  });

  await t.test('correction to the line identity clears the observation, preserving its original evidence in the audit log', async () => {
    let report = await newReport(department, '2026-E');
    const lines = '/' + report._id + '/quantity-lines';
    const write = (method, endpoint, fields, status) =>
      request(office, method, endpoint, { ...fields, expectedRevision: report.revision }, status);
    report = await write('POST', lines, bulk, 201);
    const lineId = report.quantityLines[0]._id;
    const path = lines + '/' + lineId;
    const physical = { countedQuantity: 17, confirmed: true, inspectorName: 'Nguyễn Hải An', note: 'Đếm ghế xếp kho A' };
    report = await write('PUT', path + '/count', physical, 200);
    report = await write('PUT', path, { ...bulk, reference: 'SỔ-ĐÚNG', name: 'Ghế gấp chỉnh lý' }, 200);
    const corrected = report.quantityLines[0];
    assert.equal(corrected._id, lineId);
    assert.equal(corrected.confirmed, false);
    assert.deepEqual(comparison(corrected), [null, null, null]);
    assert.ok(!corrected.inspectorName && !corrected.note);
    const events = await db.collection('auditlogs').find({ entityId: report._id, user: 'office_qa' }).toArray();
    const edit = events.find(e => e.details.includes('SỔ-ĐÚNG') && e.details.includes(bulk.reference));
    assert.ok(edit, 'a committed change from the earlier reference to the corrected reference is logged');
    for (const term of [lineId, '17', physical.inspectorName, physical.note]) {
      assert.ok(edit.details.includes(term), 'previous count evidence in the same correction event: ' + term);
    }
  });
});
