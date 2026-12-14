import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { devNull } from 'node:os';
import test from 'node:test';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { buildIsolatedE2eMongoTarget } from '../helpers/databaseSafety.js';

test('product counts keep anonymous physical quantities separate from evidence about individual asset codes', {
  skip: !process.env.TEST_MONGODB_URI && 'Requires a disposable MongoDB replica set',
}, async t => {
  const { uri, dbName } = buildIsolatedE2eMongoTarget({ testUri: process.env.TEST_MONGODB_URI });
  Object.assign(process.env, { DOTENV_CONFIG_PATH: devNull, NODE_ENV: 'test', PORT: '0', MONGODB_URI: uri,
    JWT_SECRET: randomBytes(32).toString('hex'), RELEASE_MAINTENANCE_MODE: 'false', RELEASE_ADMIN_PILOT: 'false',
    AUDIT_STORAGE: 'mongodb', UPLOAD_STORAGE: 'gridfs' });
  const { startServer } = await import('../server.js');
  const { stopAuditReliability } = await import('../helpers/auditReliability.js');
  const client = await mongoose.mongo.MongoClient.connect(uri);
  const db = client.db(dbName);
  let owner = false, server;
  t.after(async () => {
    try {
      if (server) await new Promise(resolve => server.close(resolve));
      await stopAuditReliability({ replay: false });
      await mongoose.disconnect();
      if (owner) await db.dropDatabase();
    } finally { await client.close(); }
  });
  assert.equal(await db.listCollections().hasNext(), false);
  await db.createCollection('auditoutboxes');
  owner = true;
  server = await startServer({ host: '127.0.0.1' });
  const api = 'http://127.0.0.1:' + server.address().port + '/api/inventory/audits';
  const department = 'Bến Thủy - Hội trường';
  const chair = 'Ghế xếp Hòa phát', desk = 'Bàn bóng ban';
  const codes = [2, 3, 4, 5, 6].map(i => 'BT.HT-NT.24-00' + i);
  const deskCode = 'BT.HT-NT.24-001';
  const baseline = (code, name) => ({ code, name, department, status: 'Kém phẩm chất', condition: 70 });
  await db.collection('equipment').insertMany([baseline(deskCode, desk), ...codes.map(code => baseline(code, chair))]);
  const createUser = async (username, role, unit, fullName) => {
    const { insertedId } = await db.collection('users').insertOne({ username, role, department: unit, fullName,
      isNamedAccount: role === 'USER', isActive: true, mustChangePassword: false, passwordVersion: 1 });
    return { id: String(insertedId), fullName, token: jwt.sign({ id: insertedId, passwordVersion: 1 }, process.env.JWT_SECRET) };
  };
  const hcth = await createUser('office', 'HCTH', department, 'Phòng HCTH');
  const field = await createUser('field', 'USER', 'Đơn vị phối hợp', 'Người trực tiếp đếm');
  const reader = await createUser('reader', 'USER', department, 'Người xem cùng đơn vị');
  async function request(actor, method, path, body, status) {
    const response = await fetch(api + path, { method,
      headers: { Authorization: 'Bearer ' + actor.token, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await response.json();
    assert.equal(response.status, status, method + ' ' + path + ' ' + (data.message || ''));
    return data;
  }
  const create = period => request(hcth, 'POST', '', { department, period, title: 'Hội trường ' + period }, 201);
  const groupFor = (report, code) => report.productGroups.find(g => g.equipmentCodes.includes(code));
  const write = (report, actor, method, path, body, status) =>
    request(actor, method, '/' + report._id + path, { expectedRevision: report.revision ?? 0, ...body }, status);
  const groupPath = (group, operation) => '/product-groups/' + encodeURIComponent(group.key) + '/' + operation;
  const counted = (report, group, actor, actualQuantity, status, fields = {}) =>
    write(report, actor, 'PUT', groupPath(group, 'count'), { actualQuantity, ...fields }, status);
  const close = (report, status) => write(report, hcth, 'PUT', '', { status: 'Hoàn tất' }, status);
  const named = { inspectorName: 'Người kiểm theo phiếu giấy' };
  const found = { ...named, presence: 'found', actualStatus: 'Tốt', condition: 95, recommendation: 'Không' };

  await t.test('same chairs form one row in an existing draft and a single count never guesses individual identities', async () => {
    let report = await create('2026-A');
    const group = groupFor(report, codes[0]);
    assert.equal(group.name, chair);
    assert.deepEqual([...group.equipmentCodes].sort(), codes);
    assert.equal(report.productGroups.length, 2);
    assert.ok(!group.count);
    await counted(report, group, reader, 4, 403);
    report = await write(report, hcth, 'PUT', '/counters', { counters: [{ userId: field.id, identityVersion: 0 }], reason: 'Kiểm kê ghế' }, 200);
    await counted(report, group, field, 4, 403, named);
    for (const invalid of [null, -1, 0.5]) await counted(report, group, field, invalid, 400);
    report = await counted(report, group, field, 0, 200, { note: 'Đã tìm tại hội trường' });
    assert.equal(groupFor(report, codes[0]).count.actualQuantity, 0);
    assert.equal(groupFor(report, codes[0]).count.inspectorName, field.fullName);
    await close(report, 409);
    await counted(report, group, field, 2, 409, { expectedRevision: report.revision - 1 });
    report = await counted(report, group, field, 7, 200);
    assert.equal(groupFor(report, codes[0]).count.actualQuantity, 7);
    report = await counted(report, group, hcth, 4, 200, named);
    const visible = await request(reader, 'GET', '/' + report._id, undefined, 200);
    assert.deepEqual([groupFor(visible, codes[0]).count.inspectorName, groupFor(visible, codes[0]).count.checkedBy], [named.inspectorName, 'office']);
    assert.ok(visible.items.filter(i => codes.includes(i.equipmentCode)).every(i => i.presence === 'unchecked' && !i.checkedAt));
    await write(report, hcth, 'PATCH', '/items/' + codes[0], found, 409);
    report = await counted(report, group, hcth, 3, 200);
    const updatedCount = groupFor(report, codes[0]).count;
    assert.equal(updatedCount.inspectorName, undefined);
    assert.equal(updatedCount.checkedBy, 'office');
    assert.equal(updatedCount.checkedByName, hcth.fullName);
    assert.ok(Date.parse(updatedCount.checkedAt));
    report = await counted(report, groupFor(report, deskCode), hcth, 0, 200, { inspectorName: ' ' });
    assert.deepEqual(report.missingInspectors, []);
    const signed = await close(report, 200);
    assert.equal(signed.status, 'Hoàn tất');
    assert.equal(groupFor(signed, codes[0]).count.actualQuantity, 3);
    await counted(signed, group, hcth, 5, 409, named);
    await write(signed, hcth, 'POST', groupPath(group, 'remove'), {}, 409);
    const chairs = await db.collection('equipment').find({ code: { $in: codes } }).toArray();
    assert.ok(chairs.every(a => a.status === 'Kém phẩm chất' && a.condition === 70 && !a.history?.length));
    assert.equal(signed.inventoryMode, 'quantity');
    assert.equal(groupFor(signed, deskCode).count.actualQuantity, 0);
    assert.equal(groupFor(signed, deskCode).count.inspectorName, undefined);
    assert.equal((await db.collection('equipment').findOne({ code: deskCode })).condition, 70);
    const auditEvents = await db.collection('auditlogs').find({ entityId: report._id }).toArray();
    assert.ok(auditEvents.some(e => e.user === 'field' && e.details.includes(field.fullName)));
    const replacement = auditEvents.find(e => e.user === 'office' && e.details.includes('Trước: 4 (') && e.details.includes('Sau: 3 ('));
    const [before, after] = replacement.details.split('Sau:');
    assert.ok(before.includes('người kiểm kê: ' + named.inspectorName));
    assert.ok(!after.includes('người kiểm kê:'));
    assert.ok(after.includes('người ghi: ' + hcth.fullName + ' / office / ' + hcth.id));
  });

  await t.test('coded ledger counts a group once alongside outside discoveries and invalidates prior confirmations', async () => {
    let report = await create('2026-B');
    report = await write(report, hcth, 'PATCH', '/items/' + codes[0], found, 200);
    const fullGroup = groupFor(report, codes[0]);
    assert.equal(fullGroup.individualFound, 1);
    report = await counted(report, fullGroup, hcth, 0, 200, named);
    report = await counted(report, fullGroup, hcth, 3, 200, named);
    const ledger = { reference: 'SỔ GHẾ', name: chair, unit: 'cái', bookQuantity: 5, mode: 'coded', equipmentCodes: codes.slice(0, 3) };
    await write(report, hcth, 'POST', '/quantity-lines', ledger, 409);
    report = await write(report, hcth, 'POST', groupPath(fullGroup, 'remove'), {}, 200);
    assert.ok(!groupFor(report, codes[0]).count);
    assert.equal(report.items.find(i => i.equipmentCode === codes[0]).presence, 'found');
    report = await write(report, hcth, 'POST', '/extras', { equipmentName: chair, note: 'Ghế chưa có mã ở bục', ...named }, 201);
    report = await write(report, hcth, 'POST', '/quantity-lines', { ...ledger, extraIds: [report.extras[0]._id] }, 201);
    assert.equal(report.productGroups.length, 3);
    const first = groupFor(report, codes[0]);
    const second = groupFor(report, codes[4]);
    assert.notEqual(first.key, second.key);
    assert.deepEqual([...first.equipmentCodes].sort(), codes.slice(0, 3));
    assert.deepEqual([...second.equipmentCodes].sort(), codes.slice(3));
    assert.equal(first.ledgerReference, ledger.reference);
    const line = report.quantityLines[0];
    const confirm = () => write(report, hcth, 'PUT', '/quantity-lines/' + line._id + '/count', { ...named, confirmed: true }, 200);
    report = await counted(report, first, hcth, 2, 200, named);
    report = await confirm();
    assert.deepEqual([report.quantityLines[0].actualQuantity, report.quantityLines[0].shortage], [3, 2]);
    report = await counted(report, first, hcth, 3, 200, named);
    assert.deepEqual([report.quantityLines[0].actualQuantity, report.quantityLines[0].confirmed, report.quantityLines[0].shortage], [4, false, null]);
    assert.ok(!report.quantityLines[0].inspectorName);
    report = await confirm();
    report = await write(report, hcth, 'POST', groupPath(first, 'remove'), {}, 200);
    assert.deepEqual([report.quantityLines[0].actualQuantity, report.quantityLines[0].confirmed, report.quantityLines[0].shortage], [2, false, null]);
    await close(report, 409);
  });

  await t.test('concurrent updates from one revision produce one observation and legacy closed reports stay frozen', async () => {
    let report = await create('2026-C');
    const group = groupFor(report, codes[0]);
    const endpoint = api + '/' + report._id + groupPath(group, 'count');
    const save = actualQuantity => fetch(endpoint, { method: 'PUT', headers: { Authorization: 'Bearer ' + hcth.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ actualQuantity, ...named, expectedRevision: report.revision }) });
    const before = report.revision;
    assert.deepEqual((await Promise.all([save(2), save(5)])).map(r => r.status).sort(), [200, 409]);
    report = await request(hcth, 'GET', '/' + report._id, undefined, 200);
    assert.equal(report.revision, before + 1);
    assert.ok([2, 5].includes(groupFor(report, codes[0]).count.actualQuantity));
    const { insertedId } = await db.collection('inventoryaudits').insertOne({
      department, title: 'Hồ sơ trước đây', period: '2024', status: 'Hoàn tất', items: report.items, revision: 0,
    });
    const old = await request(hcth, 'GET', '/' + insertedId, undefined, 200);
    assert.equal(old.items.length, 6);
    assert.equal(old.inventoryMode, undefined);
    assert.equal(old.productGroups.length, 1);
    await counted(old, group, hcth, 1, 409, named);
  });

  await t.test('an open legacy audit can recount one item and record several off-book units without touching the catalog', async () => {
    const catalog = await db.collection('equipment').findOne({ code: deskCode });
    const { insertedId } = await db.collection('inventoryaudits').insertOne({
      title: 'Biên bản dở dang', status: 'Đang kiểm kê', creationScope: 'department', department, period: '2025',
      items: [{ department, equipmentCode: deskCode, equipmentName: desk, ...found, checkedBy: 'old', checkedAt: new Date() }],
    });
    const path = '/' + insertedId;
    let report = await request(hcth, 'GET', path, undefined, 200);
    assert.equal(report.inventoryMode, 'quantity');
    assert.equal(groupFor(report, deskCode).individualFound, 1);
    report = await counted(report, groupFor(report, deskCode), hcth, 0, 200, { ...named, unit: 'cái' });
    const extra = { equipmentName: 'Ghế bổ sung', actualQuantity: 3, unit: 'cái', ...named };
    await write(report, hcth, 'POST', '/extras', { ...extra, equipmentCode: 'TEM-01' }, 400);
    for (const n of [-1, 0, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      await write(report, hcth, 'POST', '/extras', { ...extra, actualQuantity: n }, 400);
    }
    report = await write(report, hcth, 'POST', '/extras', extra, 201);
    const extraId = report.extras[0]._id;
    report = await write(report, hcth, 'POST', '/quantity-lines', {
      reference: 'SỔ-01', name: extra.equipmentName, unit: ' CÁI ', bookQuantity: 2, mode: 'coded', extraIds: [extraId], equipmentCodes: [deskCode],
    }, 201);
    const linePath = '/quantity-lines/' + report.quantityLines[0]._id + '/count';
    report = await write(report, hcth, 'PUT', linePath, { confirmed: true, ...named }, 200);
    assert.deepEqual([report.quantityLines[0].actualQuantity, report.quantityLines[0].surplus], [3, 1]);
    report = await counted(report, groupFor(report, deskCode), hcth, 0, 200, { ...named, unit: 'bộ' });
    assert.deepEqual([report.quantityLines[0].unitConflict, report.quantityLines[0].actualQuantity, report.quantityLines[0].surplus,
      report.quantityLines[0].countReady, report.quantityLines[0].confirmed], [true, null, null, false, false]);
    const refusal = await write(report, hcth, 'PUT', linePath, { confirmed: true, ...named }, 409);
    assert.match(refusal.message, /đơn vị tính khác nhau/);
    await close(report, 409);
    report = await counted(report, groupFor(report, deskCode), hcth, 0, 200, { ...named, unit: 'cái' });
    report = await counted(report, groupFor(report, deskCode), hcth, 0, 200, named);
    assert.equal(groupFor(report, deskCode).count.unit, 'cái');
    report = await write(report, hcth, 'PATCH', '/extras/' + extraId, { equipmentName: extra.equipmentName, note: 'Tại kho', ...named }, 200);
    assert.deepEqual([report.extras[0].actualQuantity, report.extras[0].unit, report.quantityLines[0].confirmed], [3, 'cái', false]);
    report = await write(report, hcth, 'PUT', linePath, { confirmed: true, ...named }, 200);
    report = await close(report, 200);
    assert.equal(report.inventoryMode, 'quantity');
    assert.equal(groupFor(report, deskCode).count.actualQuantity, 0);
    assert.equal(report.items[0].checkedBy, 'old');
    assert.deepEqual(await db.collection('equipment').findOne({ code: deskCode }), catalog);
  });

  await t.test('product counts need no signatory to close while other missing names can be repaired without rewriting observations', async () => {
    let report = await create('2026-ghi-ten');
    const id = new mongoose.Types.ObjectId(report._id);
    const path = '/' + report._id;
    const audits = db.collection('inventoryaudits');
    report = await write(report, hcth, 'PUT', '/counters', { counters: [{ userId: field.id, identityVersion: 0 }], reason: 'Đếm tại hội trường' }, 200);
    report = await write(report, field, 'PATCH', '/items/' + codes[0], { ...found, inspectorName: field.fullName }, 200);
    report = await write(report, hcth, 'PATCH', '/items/' + deskCode, { presence: 'missing', note: 'Đã kiểm tra tại chỗ', ...named }, 200);
    report = await write(report, hcth, 'POST', '/extras', { equipmentName: 'Tủ', note: 'Sau sân khấu', ...named }, 201);
    report = await write(report, hcth, 'POST', '/quantity-lines', {
      reference: 'SỔ 1', name: chair, mode: 'coded', bookQuantity: 5, equipmentCodes: codes,
    }, 201);
    const groupKey = groupFor(report, codes[0]).key;
    report = await counted(report, groupFor(report, codes[0]), hcth, 4, 200, named);
    report = await write(report, hcth, 'PUT', '/quantity-lines/' + report.quantityLines[0]._id + '/count', { confirmed: true, ...named }, 200);
    assert.deepEqual(report.missingInspectors, []);
    const saved = await audits.findOne({ _id: id });
    const paths = ['items.0.inspectorName', 'items.1.inspectorName', 'extras.0.inspectorName', 'productCounts.0.inspectorName', 'quantityLines.0.inspectorName'];
    await audits.updateOne({ _id: id }, { $unset: Object.fromEntries(paths.map(p => [p, 1])) });
    report = await request(hcth, 'GET', path, undefined, 200);
    assert.deepEqual(report.missingInspectors.map(g => [g.kind, g.key]), [
      ['item', deskCode], ['extra', report.extras[0]._id], ['ledger', report.quantityLines[0]._id],
    ]);
    const deficits = report.missingInspectors;
    const correct = (actor, gap, name, status) => write(report, actor, 'PATCH', '/inspector', {
      kind: gap.kind, key: gap.key, inspectorName: name,
    }, status);
    await correct(field, deficits[1], field.fullName, 403);
    await correct(hcth, deficits[1], ' ', 400);
    const correctedName = 'Trần Hải An';
    for (const [i, gap] of deficits.entries()) {
      const blocked = await close(report, 409);
      assert.match(blocked.message, /họ tên người trực tiếp kiểm kê/);
      const previousRevision = report.revision;
      report = await correct(hcth, gap, correctedName, 200);
      assert.equal(report.revision, previousRevision + 1);
      assert.deepEqual(report.missingInspectors, deficits.slice(i + 1));
      await write(report, hcth, 'PATCH', '/inspector', {
        expectedRevision: previousRevision, kind: gap.kind, key: gap.key, inspectorName: correctedName,
      }, 409);
      await correct(hcth, gap, 'Người khác', 409);
    }
    const repaired = await audits.findOne({ _id: id });
    assert.equal(repaired.items[1].inspectorName, undefined);
    for (const [fieldName, rows] of [['items', [0]], ['extras', [0]], ['quantityLines', [0]]]) {
      for (const index of rows) {
        assert.deepEqual(repaired[fieldName][index], { ...saved[fieldName][index], inspectorName: correctedName });
      }
    }
    assert.equal(await db.collection('auditlogs').countDocuments({ entityId: report._id, user: 'office', details: /Bổ sung người trực tiếp kiểm kê: Trần Hải An/ }), deficits.length);
    assert.equal(report.quantityLines[0].confirmed, true);
    const unnamedCount = groupFor(report, codes[0]).count;
    assert.equal(unnamedCount.inspectorName, undefined);
    report = await correct(hcth, { kind: 'group', key: groupKey }, correctedName, 200);
    assert.deepEqual(groupFor(report, codes[0]).count, { ...unnamedCount, inspectorName: correctedName });
    assert.deepEqual(report.missingInspectors, []);
    report = await close(report, 200);
    assert.equal(report.status, 'Hoàn tất');
    assert.equal(report.missingInspectors, undefined);
    // A signed historical report may legitimately predate the inspector field.
    await audits.updateOne({ _id: id }, { $unset: { 'items.1.inspectorName': 1 } });
    const frozen = await audits.findOne({ _id: id });
    await correct(hcth, deficits[1], correctedName, 409);
    const closed = await request(hcth, 'GET', path, undefined, 200);
    assert.equal(closed.missingInspectors, undefined);
    assert.equal(closed.items[1].inspectorName, undefined);
    assert.deepEqual(await audits.findOne({ _id: id }), frozen);
  });

  await t.test('same names with different specifications stay separate, using the report snapshot after a catalog edit', async () => {
    const name = 'Ghế văn phòng', variants = [['VP-01', 'Có tay vịn'], ['VP-02', 'Có tay vịn'], ['VP-03', 'Không tay vịn'], ['VP-04', 'Không tay vịn']];
    await db.collection('equipment').insertMany(variants.map(([code, specs]) => ({ ...baseline(code, name), specs })));
    const report = await create('2026-D');
    const product = groupFor(report, 'VP-01');
    assert.equal(product.specs, 'Có tay vịn');
    assert.deepEqual([...product.equipmentCodes].sort(), ['VP-01', 'VP-02']);
    assert.deepEqual([...groupFor(report, 'VP-03').equipmentCodes].sort(), ['VP-03', 'VP-04']);
    await db.collection('equipment').updateOne({ code: 'VP-02' }, { $set: { specs: 'Không tay vịn' } });
    const saved = await counted(report, product, hcth, 2, 200, named);
    assert.equal(groupFor(saved, 'VP-02').key, product.key);
    assert.equal(groupFor(saved, 'VP-02').count.actualQuantity, 2);
    assert.ok(!groupFor(saved, 'VP-03').count);
  });

  await t.test('a borrowed grouped printer can be linked by serial, reopening only affected totals and locking its observed room', async () => {
    const owner = 'Phòng in chủ quản', holder = 'Phòng đang mượn máy', name = 'Máy in A4';
    const local = 'MI-LOCAL', borrowed = 'MI-LOAN', other = 'MI-OTHER';
    await db.collection('equipment').insertMany([[owner, borrowed, 'SN-101'], [owner, other, 'SN-102'], [holder, local, 'SN-103']]
      .map(([department, code, serial]) => ({ ...baseline(code, name), department, assetProfile: { typeCode: 'MI', values: { serial } } })));
    const start = department => request(hcth, 'POST', '', { title: 'Máy in đang mượn', period: 'floor-serial', department }, 201);
    let a = await start(owner), b = await start(holder);
    const oldGroup = groupFor(a, borrowed);
    a = await counted(a, oldGroup, hcth, 1, 200);
    b = await counted(b, groupFor(b, local), hcth, 2, 200);
    b = await write(b, hcth, 'POST', '/field-observations', { equipmentName: name, serial: 'sn-101',
      location: holder, evidence: 'Đọc nhãn ở mặt sau máy' }, 200);
    const rowPath = '/field-observations/' + b.fieldObservations[0]._id + '/resolve';
    await write(b, hcth, 'POST', rowPath, { outcome: 'extra', reason: 'Thử ghi ngoài sổ' }, 409);
    const match = { outcome: 'matched', reportId: a._id, targetRevision: a.revision, reason: 'Kiểm tra nhãn và phiếu mượn' };
    await write(b, hcth, 'POST', rowPath, { ...match, equipmentCode: other }, 409);
    b = await write(b, hcth, 'POST', rowPath, { ...match, equipmentCode: borrowed }, 200);
    const matched = b.fieldObservations[0];
    assert.equal(matched.targetDepartment, owner);
    assert.equal(matched.verifiedSerial, 'sn-101');
    a = await request(hcth, 'GET', '/' + a._id, undefined, 200);
    assert.equal(groupFor(a, borrowed).countPolicy, 'individual');
    assert.equal(groupFor(a, borrowed).individualFound, 1);
    assert.equal(a.items.find(i => i.equipmentCode === borrowed).observedDepartment, holder);
    assert.equal(groupFor(a, other).count, undefined);
    assert.equal(groupFor(b, local).count, undefined);
    await counted(a, oldGroup, hcth, 2, 404);
    await write(a, hcth, 'PUT', '/items/' + borrowed + '/field-result', { method: 'tag', tag: borrowed, location: owner }, 409);
    b = await write(b, hcth, 'POST', '/field-observations', { equipmentName: name, location: holder + ' - kho',
      tag: borrowed, evidence: 'Tem QR' }, 200);
    const secondPath = '/field-observations/' + b.fieldObservations[1]._id + '/resolve';
    await write(b, hcth, 'POST', secondPath, { ...match, targetRevision: a.revision, equipmentCode: borrowed }, 409);
    b = await write(b, hcth, 'POST', secondPath, { outcome: 'excluded', reason: 'Phòng xác nhận vị trí ghi nhầm' }, 200);
    b = await counted(b, groupFor(b, local), hcth, 1, 200);
    a = await counted(a, groupFor(a, other), hcth, 1, 200);
    const signedA = await close(a, 200), signedB = await close(b, 200);
    assert.equal(groupFor(signedA, borrowed).individualFound + groupFor(signedA, other).count.actualQuantity + groupFor(signedB, local).count.actualQuantity, 3);
  });

  await t.test('one tagged chair can be identified within its own report while the remaining chairs stay countable together', async () => {
    let report = await create('chair-by-tag');
    report = await counted(report, groupFor(report, codes[0]), hcth, 4, 200);
    report = await write(report, hcth, 'POST', '/field-observations', {
      equipmentName: chair, location: department, tag: codes[0], evidence: 'Đọc tem ghế',
    }, 200);
    report = await write(report, hcth, 'POST', '/field-observations/' + report.fieldObservations[0]._id + '/resolve', {
      outcome: 'matched', reportId: report._id, equipmentCode: codes[0], targetRevision: report.revision, reason: 'Tem khớp danh mục',
    }, 200);
    assert.equal(report.fieldObservations[0].status, 'matched');
    assert.equal(groupFor(report, codes[0]).individualFound, 1);
    const remaining = groupFor(report, codes[1]);
    assert.equal(remaining.countPolicy, 'group');
    assert.equal(remaining.count, undefined);
    assert.deepEqual(new Set(remaining.equipmentCodes), new Set(codes.slice(1)));
    report = await counted(report, remaining, hcth, 3, 200);
    assert.equal(groupFor(report, codes[1]).count.actualQuantity + groupFor(report, codes[0]).individualFound, 4);
  });

  await t.test('a borrowed computer can be found in an empty room and reconciled exactly once on the owning report', async () => {
    const owner = 'Phòng máy thử', borrower = 'Cửa Lò - Phòng An toàn';
    const pc = 'VP.KT-MT.26-001', second = 'VP.KT-MT.26-002';
    await db.collection('equipment').insertMany([pc, second].map(code => ({ ...baseline(code, 'Máy tính Dell'), department: owner })));
    const start = unit => request(hcth, 'POST', '', { title: 'Kiểm hiện trường', period: 'field-2026', department: unit }, 201);
    let a = await start(owner), b = await start(borrower);
    const pcs = groupFor(a, pc);
    assert.equal(pcs.countPolicy, 'individual');
    await counted(a, pcs, hcth, 2, 409);
    const checkPath = '/items/' + second + '/field-result';
    await write(a, hcth, 'PUT', checkPath, { method: 'tag', tag: pc, location: owner }, 400);
    a = await write(a, hcth, 'PUT', checkPath, { method: 'evidence', evidence: 'Đã đối chiếu serial 1234', location: owner }, 200);
    assert.equal(groupFor(a, pc).individualFound, 1);
    await write(b, hcth, 'POST', '/extras', { ...named, equipmentName: 'Máy mượn', equipmentCode: pc }, 409);
    const upload = new FormData();
    upload.append('file', new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/w8AAgMBgTeDhHQAAAAASUVORK5CYII=', 'base64')], {type:'image/png'}), 'serial.png');
    const base = new URL(api).origin;
    const photoResponse = await fetch(base + '/api/upload', { method:'POST', headers:{ Authorization:'Bearer '+hcth.token }, body:upload });
    assert.equal(photoResponse.status,200);
    const {url:photo} = await photoResponse.json();
    b = await write(b, hcth, 'POST', '/field-observations', { equipmentName: 'Máy tính Dell', location: borrower, tag: pc, evidence: 'Serial Dell 01', photo }, 200);
    assert.equal(b.fieldObservations[0].photo,photo);
    const roomReader = await createUser('field-photo-reader','USER',borrower,'Người nhận bàn giao');
    assert.equal((await fetch(base + photo,{headers:{Authorization:'Bearer '+roomReader.token}})).status,200);
    assert.equal(b.extras?.length ?? 0, 0);
    await close(b, 409);
    const row = b.fieldObservations[0];
    const resolution = { outcome: 'matched', reportId: a._id, equipmentCode: pc, targetRevision: a.revision, reason: 'Khớp phiếu mượn' };
    const resolve = '/field-observations/' + row._id + '/resolve';
    await write(b, reader, 'POST', resolve, resolution, 403);
    const aid = new mongoose.Types.ObjectId(a._id), bid = new mongoose.Types.ObjectId(b._id), campaignId = new mongoose.Types.ObjectId();
    const audits = db.collection('inventoryaudits'), campaigns = db.collection('inventorycampaigns');
    await audits.updateMany({_id:{$in:[aid,bid]}},{$set:{campaignId}});
    const source = await audits.findOne({_id:aid});
    const stale = new mongoose.Types.ObjectId();
    await audits.insertOne({...source, _id:stale, status:'Hoàn tất', items:source.items.map(item=>({...item, presence:'found'}))});
    await campaigns.insertOne({_id:campaignId, rooms:[{reportId:aid},{reportId:bid}]});
    // An older signed version already saw the machine. Resolving against it would
    // otherwise silently mark the source complete while the current report stays unchecked.
    await write(b,hcth,'POST',resolve,{...resolution, reportId:String(stale)},409);
    await campaigns.updateOne({_id:campaignId},{$set:{'rooms.1.reportId':stale}});
    await write(b,hcth,'POST',resolve,resolution,409);
    await campaigns.updateOne({_id:campaignId},{$set:{'rooms.1.reportId':bid, closedAt:new Date()}});
    await write(b,hcth,'POST',resolve,resolution,409);
    await campaigns.updateOne({_id:campaignId},{$unset:{closedAt:1}});
    await write(b,hcth,'POST',resolve,{...resolution,equipmentCode:second},409);
    assert.equal((await audits.findOne({_id:bid})).fieldObservations[0].status,'pending');
    assert.equal((await audits.findOne({_id:aid})).revision,a.revision);
    b = await write(b, hcth, 'POST', resolve, resolution, 200);
    await write(b, hcth, 'POST', resolve, resolution, 409);
    a = await request(hcth, 'GET', '/' + a._id, undefined, 200);
    assert.equal(groupFor(a, pc).individualFound, 2);
    assert.equal(a.items.find(row => row.equipmentCode === pc).observedLocation, borrower);
    assert.equal(b.fieldObservations[0].targetReport, a._id);
    b = await write(b,hcth,'POST','/field-observations', {equipmentName:'Máy đã dán nhầm tem', location:borrower,
      tag:second, evidence:'Đã chụp nhãn Dell'},200);
    const misapplied = b.fieldObservations[1];
    const correct = { ...resolution, targetRevision:a.revision, tagCorrection:{observedTag:second, verifiedCode:pc, evidence:'Serial Dell 01 trên nhãn máy khớp phiếu giao'} };
    const fixPath = '/field-observations/' + misapplied._id + '/resolve';
    await write(b,hcth,'POST',fixPath,{...correct,tagCorrection:{...correct.tagCorrection,observedTag:pc}},409);
    b = await write(b,hcth,'POST',fixPath,correct,200);
    assert.equal(b.fieldObservations[1].tag,second);
    assert.equal(b.fieldObservations[1].tagCorrection.verifiedCode,pc);
    assert.equal(b.fieldObservations[1].tagCorrection.verifiedBy,'office');
    assert.ok(await db.collection('auditlogs').findOne({entityId:b._id,details:{$regex:'Đính chính tem'}}));
    assert.equal((await audits.findOne({_id:stale})).revision,source.revision);
    assert.equal((await db.collection('equipment').findOne({code:pc})).department, owner);
    assert.equal((await close(a, 200)).status, 'Hoàn tất');
    await close(b, 409);
    b = await write(b, hcth, 'PUT', '/room-visit', {}, 200);
    assert.equal((await close(b, 200)).extras?.length ?? 0, 0);
  });

  await t.test('separate room readings including explicit zeros total once and stale room edits cannot erase another room', async () => {
    const period = 'rooms-2026';
    let report = await request(hcth, 'POST', '', { title: 'Hai phòng', period, department,
      items: codes.slice(0, 2).map(equipmentCode => ({ equipmentCode, equipmentName: chair, department, actualStatus: 'Tốt' })) }, 201);
    const rooms = ['Phòng số 1', 'Phòng số 2'];
    await db.collection('inventoryaudits').updateOne({_id: new mongoose.Types.ObjectId(report._id)}, {$set: {fieldLocations: rooms}});
    const group = groupFor(report, codes[0]);
    await counted(report, group, hcth, 2, 400);
    report = await counted(report, group, hcth, 2, 200, {location: rooms[0]});
    assert.equal(groupFor(report, codes[0]).count, undefined);
    await close(report, 409);
    await counted(report, group, hcth, 0, 409, {location:rooms[1], expectedRevision:report.revision-1});
    report = await counted(report, group, hcth, 0, 200, {location: rooms[1]});
    assert.equal(groupFor(report, codes[0]).count.actualQuantity, 2);
    assert.deepEqual(groupFor(report, codes[0]).locationCounts.map(row => row.actualQuantity), [2,0]);
    assert.ok(report.items.every(row => row.presence === 'unchecked'));
    report = await write(report,hcth,'POST',groupPath(group,'remove'),{location:rooms[0]},200);
    assert.equal(groupFor(report, codes[0]).count, undefined);
    assert.equal(groupFor(report, codes[0]).locationCounts[0].actualQuantity, 0);
    await close(report,409);
    report = await counted(report, group, hcth, 3, 200, {location:rooms[0]});
    assert.equal(groupFor(await close(report,200),codes[0]).count.actualQuantity,3);
  });

  await t.test('a campaign recount keeps the original cutoff and signed result when the catalog changes', async () => {
    const period = 'recount-campaign', location = 'Nhà A', code = 'RC-1', dept = 'Phòng thử kiểm lại';
    const campaign = new mongoose.Types.ObjectId();
    await db.collection('equipment').insertOne({...baseline(code, chair), department:dept});
    const meta = {department:dept, period, title:'Kiểm lại kỳ chung'};
    let report = await request(hcth,'POST','',meta,201);
    const id = new mongoose.Types.ObjectId(report._id);
    await db.collection('inventoryaudits').updateOne({_id:id}, {$set:{campaignId:campaign, fieldLocations:[location]}});
    await db.collection('inventorycampaigns').insertOne({_id:campaign, title:meta.title, period, openedBy:'office', openedAt:new Date(),
      rooms:[{_id:new mongoose.Types.ObjectId(), department:dept, location, reportId:id, visitedAt:new Date()}]});
    report = await counted(report,groupFor(report,code),hcth,1,200);
    const old = await close(report,200);
    await db.collection('equipment').updateOne({code},{$set:{department:'Đã chuyển sang đơn vị khác'}});
    const next = await request(hcth,'POST','',{...meta, recountOf:old._id},201);
    assert.deepEqual(next.fieldLocations,[location]);
    assert.equal(next.campaignId,String(campaign));
    assert.equal(next.items[0].equipmentCode,code);
    assert.equal(groupFor(next,code).count,undefined);
    const active = await db.collection('inventorycampaigns').findOne({_id:campaign});
    assert.equal(String(active.rooms[0].reportId),next._id);
    assert.equal(active.rooms[0].visitedAt,undefined);
    assert.equal(groupFor(await request(hcth,'GET','/'+old._id,undefined,200),code).count.actualQuantity,1);
    assert.equal((await request(hcth,'POST','',{...meta,recountOf:old._id},200))._id,next._id);
    const second = await close(await counted(next,groupFor(next,code),hcth,0,200),200);
    await db.collection('inventorycampaigns').updateOne({_id:campaign},{$set:{closedAt:new Date()}});
    const supplement = await request(hcth,'POST','',{...meta,recountOf:second._id},201);
    assert.equal(supplement.campaignId,String(campaign));
    assert.equal(String((await db.collection('inventorycampaigns').findOne({_id:campaign})).rooms[0].reportId),second._id);
  });
});
