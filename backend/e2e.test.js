import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import bcrypt from 'bcrypt';
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import { buildIsolatedE2eMongoTarget } from './helpers/databaseSafety.js';
import { inventorySnapshotItem } from './helpers/inventoryResults.js';

dotenv.config();

const runId = `codex_e2e_${Date.now()}`;
const password = 'Passw0rd!2026';
const deptA = 'Văn phòng Cảng - Phòng Hành chính tổng hợp';
const deptB = 'Văn phòng Cảng - Phòng Tài chính kế toán';

const S = {
  pending: 'Chờ duyệt',
  planned: 'Đã lập kế hoạch',
  directorApproved: 'TGĐ phê duyệt',
  rejected: 'Từ chối',
  inProgress: 'Đang thực hiện',
  completed: 'Hoàn tất',
  imported: 'Đã nhập kho',
  draft: 'Đang lập',
  waitingApproval: 'Chờ duyệt',
  accepted: 'Đã tiếp nhận',
  repairing: 'Đang sửa chữa',
  repaired: 'Đã hoàn thành',
  maintenanceDone: 'Đã thực hiện',
  inventoryOpen: 'Đang kiểm kê',
  disposed: 'Đã thanh lý',
  good: 'Tốt',
  poor: 'Kém phẩm chất',
  liquidated: 'Thanh lý',
  no: 'Không',
  repair: 'Sửa chữa',
};

const { uri: testMongoUri, dbName } = buildIsolatedE2eMongoTarget({
  testUri: process.env.TEST_MONGODB_URI,
  applicationUri: process.env.MONGODB_URI,
  allowRemote: process.env.ALLOW_REMOTE_E2E_DATABASE,
});

process.env.MONGODB_URI = testMongoUri;
process.env.JWT_SECRET = randomBytes(32).toString('hex');
process.env.PORT = '0';
process.env.NODE_ENV = 'test';
process.env.MONGOOSE_AUTO_INDEX = 'true';
process.env.MONGOOSE_AUTO_CREATE = 'true';
// The startup replay consumes spool files. Give this run its own directory
// even when a development or deployment .env configures a persistent spool.
const testSpool = await mkdtemp(path.join(tmpdir(), 'asset-e2e-spool-'));
process.env.AUDIT_SPOOL_DIR = testSpool;
// Keep uploaded test bytes inside the disposable database so cleanup removes
// both metadata and content without leaving local files behind.
process.env.UPLOAD_STORAGE = 'gridfs';

const [
  { startServer },
  { default: User },
  { default: Equipment },
  { default: ProcurementRequest },
  { default: RepairRequest },
  { default: AttachmentUpload },
] = await Promise.all([
  import('./server.js'),
  import('./models/User.js'),
  import('./models/Equipment.js'),
  import('./models/ProcurementRequest.js'),
  import('./models/RepairRequest.js'),
  import('./models/AttachmentUpload.js'),
]);

async function checkDepartmentEquipmentAllocation() {
  const { allocateDepartmentEquipmentBatch } = await import('./helpers/equipmentCodes.js');
  const { withRequiredTransaction } = await import('./helpers/transaction.js');
  const first = 'Cửa Lò - Phòng Quỹ';
  const second = 'Văn phòng Cảng - Phòng Quỹ';
  const prefix = 'CNT-TB-CL-Q-';
  // An old label still belongs to its original series after a transfer or archive.
  await Equipment.create({ code: prefix + '000998', name: 'Fixture', department: second, archivedAt: new Date() });
  async function issue(department, count, session) {
    const { codes, department: owner } = await allocateDepartmentEquipmentBatch(department, count, session);
    await Equipment.insertMany(codes.map(code => ({ code, department: owner, name: 'Fixture' })), { session });
    return codes;
  }
  const batches = await Promise.all([3, 2, 1].map(count =>
    withRequiredTransaction(session => issue(first, count, session))));
  const numbers = batches.flat().map(code => Number(code.slice(prefix.length))).sort((a, b) => a - b);
  assert.deepEqual(numbers, [999, 1000, 1001, 1002, 1003, 1004], 'concurrent first allocations get distinct ranges');
  assert.deepEqual(await withRequiredTransaction(session => issue(second.toUpperCase(), 1, session)), ['CNT-TB-VPC-Q-001']);
  assert.equal((await Equipment.findOne({ code: 'CNT-TB-VPC-Q-001' }).lean()).department, second);
  await Equipment.deleteOne({ code: prefix + '1004' });
  assert.deepEqual(await withRequiredTransaction(session => issue(first, 1, session)), [prefix + '1005']);

  // A restored equipment record can be ahead of the saved counter.
  await Equipment.create({ code: prefix + '001100', name: 'Fixture', department: second });
  await assert.rejects(withRequiredTransaction(async session => {
    assert.deepEqual(await issue(first, 2, session), [prefix + '1101', prefix + '1102']);
    throw new Error('abort test allocation');
  }), /abort test allocation/);
  assert.deepEqual(await withRequiredTransaction(session => issue(first, 2, session)), [prefix + '1101', prefix + '1102']);
}

async function prepareDisposableDatabase() {
  const client = new mongoose.mongo.MongoClient(testMongoUri);
  try {
    await client.connect();
    const db = client.db();
    assert.equal(db.databaseName, dbName);
    assert.match(dbName, /^codex_e2e_/);
    const { supportsTransactions } = await import('./helpers/transaction.js');
    assert.ok(supportsTransactions({ getClient: () => client }),
      'E2E cần URI replica set hoặc mongos hỗ trợ transaction. Với replica set local, đặt replicaSet=<tên> và bỏ directConnection=true.');
    assert.equal(await db.listCollections({}, { nameOnly: true }).hasNext(), false, 'Generated E2E database is already in use');
    await db.createCollection('auditoutboxes');
  } finally {
    await client.close();
  }
}

let server;
let baseUrl;

async function request(method, path, { token, body, headers } = {}) {
  const requestHeaders = { ...(headers || {}) };
  if (token) requestHeaders.Authorization = `Bearer ${token}`;

  const options = { method, headers: requestHeaders };
  if (body !== undefined) {
    options.body = JSON.stringify(body);
    options.headers['Content-Type'] = 'application/json';
  }

  const response = await fetch(`${baseUrl}${path}`, options);
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }

  return { status: response.status, data, text };
}

function expectStatus(response, status, label) {
  assert.equal(
    response.status,
    status,
    `${label}: expected HTTP ${status}, received ${response.status}. Body: ${response.text.slice(0, 1000)}`,
  );
  return response.data;
}

function assertFutureDueDate(entity, label) {
  assert.ok(entity.dueDate, `${label} has due date`);
  assert.ok(new Date(entity.dueDate).getTime() > Date.now(), `${label} due date is in the future`);
}

async function login(username) {
  const response = await request('POST', '/api/auth/login', { body: { username, password } });
  const data = expectStatus(response, 200, `login ${username}`);
  assert.ok(data.token, `login ${username} did not return a token`);
  return data.token;
}

async function loginWithPassword(username, loginPassword, expectedStatus = 200) {
  return expectStatus(
    await request('POST', '/api/auth/login', { body: { username, password: loginPassword } }),
    expectedStatus,
    `login ${username}`,
  );
}

async function uploadPdf(token, filename) {
  const form = new FormData();
  form.append(
    'file',
    new Blob(['%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n'], { type: 'application/pdf' }),
    filename,
  );
  const response = await fetch(`${baseUrl}/api/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  const body = await response.json().catch(() => ({}));
  assert.equal(response.status, 200, `upload ${filename}: ${JSON.stringify(body)}`);
  assert.match(body.url, /^\/uploads\/[A-Za-z0-9._-]+\.pdf$/);
  return body.url;
}

async function seedUsers() {
  const passwordHash = await bcrypt.hash(password, 10);
  const users = [
    { username: `${runId}_admin`, password: passwordHash, fullName: 'E2E Admin', role: 'ADMIN', department: deptA },
    { username: `${runId}_hcth`, password: passwordHash, fullName: 'E2E HCTH', role: 'HCTH', department: deptA },
    { username: `${runId}_counter2`, password: passwordHash, fullName: 'E2E HCTH 2', role: 'HCTH', department: deptB },
    { username: `${runId}_director`, password: passwordHash, fullName: 'E2E Director', role: 'DIRECTOR', department: deptA },
    {
      username: `${runId}_deputy`,
      password: passwordHash,
      fullName: 'E2E Deputy Director',
      role: 'DEPUTY_DIRECTOR',
      department: deptA,
      approvalDelegation: {
        isActive: true,
        reference: 'E2E-UQ-01',
        validFrom: new Date(Date.now() - 24 * 60 * 60 * 1000),
        validUntil: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
        scopes: ['PROCUREMENT', 'REPAIR', 'MAINTENANCE', 'DISPOSAL'],
      },
    },
    { username: `${runId}_manager`, password: passwordHash, fullName: 'E2E Manager', role: 'MANAGER', department: deptA },
    { username: `${runId}_user`, password: passwordHash, fullName: 'E2E User', role: 'USER', department: deptA },
    { username: `${runId}_other`, password: passwordHash, fullName: 'E2E Other User', role: 'USER', department: deptB },
  ].map((user) => ({
    ...user,
    mustChangePassword: false,
    passwordVersion: 0,
    passwordChangedAt: new Date(),
  }));
  await User.insertMany(users);
}

async function seedRegisteredAttachments() {
  const hcth = await User.findOne({ username: `${runId}_hcth` }).lean();
  const filenames = [
    'repair-acceptance.pdf',
    'procurement-notice.pdf',
    'duplicate.pdf',
    'quote-a.pdf',
    'quote-b.pdf',
    'quote-c.pdf',
    'contract-e2e.pdf',
    'procurement-handover.pdf',
    'maintenance-notice.pdf',
    'maintenance-acceptance.pdf',
  ];
  await AttachmentUpload.insertMany(filenames.map((filename) => ({
    _id: filename,
    path: `/uploads/${filename}`,
    uploadedBy: hcth.username,
    uploadedById: hcth._id,
    uploadedRole: hcth.role,
    uploadedDepartment: hcth.department,
    uploadedAsHcth: true,
    storageMode: 'disk',
    originalName: filename,
    contentType: 'application/pdf',
    size: 1,
  })));
}

async function prepareAdminRacePair(label) {
  await User.updateMany({ role: 'ADMIN' }, { $set: { isActive: false } });
  const passwordHash = await bcrypt.hash(password, 10);
  const [adminA, adminB] = await User.insertMany([
    {
      username: `${runId}_admin_race_${label}_a`,
      password: passwordHash,
      fullName: `E2E Admin Race ${label} A`,
      role: 'ADMIN',
      department: deptA,
      isActive: true,
      mustChangePassword: false,
      passwordVersion: 0,
      passwordChangedAt: new Date(),
    },
    {
      username: `${runId}_admin_race_${label}_b`,
      password: passwordHash,
      fullName: `E2E Admin Race ${label} B`,
      role: 'ADMIN',
      department: deptA,
      isActive: true,
      mustChangePassword: false,
      passwordVersion: 0,
      passwordChangedAt: new Date(),
    },
  ]);
  const [tokenA, tokenB] = await Promise.all([
    login(adminA.username),
    login(adminB.username),
  ]);
  assert.equal(
    await User.countDocuments({ role: 'ADMIN', isActive: { $ne: false } }),
    2,
    `${label}: race starts with exactly two active ADMINs`,
  );
  return { adminA, adminB, tokenA, tokenB };
}

async function assertLastAdminRace(label, buildRequests) {
  const pair = await prepareAdminRacePair(label);
  const responses = await Promise.all(buildRequests(pair));
  assert.equal(
    responses.filter((response) => response.status === 200).length,
    1,
    `${label}: exactly one concurrent ADMIN removal succeeds (${responses.map((item) => item.status).join(', ')})`,
  );
  const rejected = responses.find((response) => response.status !== 200);
  assert.ok(
    [400, 401, 403].includes(rejected?.status),
    `${label}: losing ADMIN removal is rejected safely (${responses.map((item) => item.status).join(', ')})`,
  );
  assert.equal(
    await User.countDocuments({ role: 'ADMIN', isActive: { $ne: false } }),
    1,
    `${label}: one active ADMIN remains after the race`,
  );
}

function quotations() {
  return [
    { supplier: 'Nhà cung cấp A', price: 7300000, attachment: '/uploads/quote-a.pdf', note: 'Đủ hồ sơ' },
    { supplier: 'Nhà cung cấp B', price: 7600000, attachment: '/uploads/quote-b.pdf', note: 'So sánh giá' },
    { supplier: 'Nhà cung cấp C', price: 7500000, attachment: '/uploads/quote-c.pdf', note: 'Đề xuất chọn' },
  ];
}

// Normal regression uses four rows; the opt-in rehearsal exercises the same
// HTTP edits and transaction on a single department with 853 physical checks.
async function verifyYearEndInventory(hcthToken, userToken) {
  const size = process.env.E2E_YEAR_END_SCALE === '853' ? 853 : 4;
  const department = `Kho kiểm kê E2E ${runId}`;
  const fixtures = Array.from({ length: size }, (_, index) => ({
    code: `KK-${runId}-${String(index).padStart(4, '0')}`,
    name: `Thiết bị ${index}`, department, status: S.good, condition: 92,
  }));
  await Equipment.insertMany([
    ...fixtures,
    { ...fixtures[0], code: `RETIRED-${runId}`, status: S.liquidated },
    { ...fixtures[0], code: `ARCHIVED-${runId}`, archivedAt: new Date() },
  ]);
  const audits = '/api/inventory/audits';
  const meta = { title: 'Kiểm kê cuối năm', period: '2026', department };
  const post = (url, body, token = hcthToken) => request('POST', url, { token, body });
  expectStatus(await post(audits, meta, userToken), 403, 'only HCTH can start an inventory');
  const secondCounter = await login(`${runId}_counter2`);
  const initial = await Promise.all([post(audits, meta), post(audits, { ...meta, title: 'Tên nhập từ máy thứ hai' }, secondCounter)]);
  assert.deepEqual(initial.map(response => response.status).sort(), [200, 201], 'only one report created by concurrent counters');
  const audit = initial.find(response => response.status === 201).data;
  assert.equal(initial.find(response => response.status === 200).data._id, audit._id);
  assert.equal(await mongoose.connection.db.collection('auditlogs').countDocuments({ action: 'TẠO MỚI', entityId: audit._id }), 1);
  expectStatus(await post(audits, { ...meta, recountOf: audit._id }), 409, 'an open count must be resumed before recounting');
  assert.equal(audit.items.length, size);
  assert.equal(audit.inventoryVersion, 2);
  assert.equal(audit.inventoryMode, 'quantity');
  assert.equal(audit.productGroups.length, size);
  assert.ok(audit.items.every((item) => item.department === department
    && item.presence === 'unchecked' && !item.checkedAt && item.bookStatus === S.good && item.bookCondition === 92));
  assert.deepEqual(audit.items.map(i => i.equipmentCode).sort(), fixtures.map(i => i.code).sort());
  const url = `${audits}/${audit._id}`;
  const count = (group, body, token = hcthToken) => request('PUT', `${url}/product-groups/${group.key}/count`, { token, body });
  const close = (expectedRevision, token = hcthToken) => request('PUT', url, {
    token, body: { expectedRevision, status: S.completed },
  });
  expectStatus(await close(0), 409, 'unfinished count cannot be posted to the ledger');
  assert.equal(await Equipment.countDocuments({ department, 'history.sourceId': `inventory:${audit._id}` }), 0);
  const inspectorName = 'Người kiểm kê E2E';
  expectStatus(await count(audit.productGroups[0], { expectedRevision: 0, actualQuantity: 1, inspectorName }, userToken), 403,
    'regular account cannot edit the count');
  expectStatus(await count(audit.productGroups[0], { expectedRevision: 0, actualQuantity: -1, inspectorName }), 400,
    'negative physical quantities are invalid');
  let revision = audit.revision;
  const [missing, reserved, transferred] = fixtures;
  const checkedAtStart = Date.now();
  for (const group of audit.productGroups) {
    const actualQuantity = group.equipmentCodes[0] === missing.code ? 0 : 1;
    const updated = expectStatus(await count(group, { actualQuantity, inspectorName, expectedRevision: revision }), 200, 'record physical quantity');
    const receipt = updated.productGroups.find(entry => entry.key === group.key).count;
    assert.equal(receipt.actualQuantity, actualQuantity);
    assert.equal(receipt.checkedBy, `${runId}_hcth`);
    assert.equal(receipt.inspectorName, inspectorName);
    assert.ok(Number.isFinite(Date.parse(receipt.checkedAt)));
    assert.equal(updated.revision, ++revision);
  }
  const extra = { equipmentName: 'Màn hình chưa có trên sổ', equipmentCode: `EXTRA-${runId}`, note: 'Tem tại phòng thực hành', inspectorName };
  expectStatus(await post(`${url}/extras`, { ...extra, expectedRevision: 0 }), 409, 'stale extra row cannot overwrite the count');
  const withExtra = expectStatus(await post(`${url}/extras`, { ...extra, expectedRevision: revision }), 201, 'record an unlisted asset');
  assert.equal(withExtra.extras.length, 1);
  assert.equal(withExtra.extras[0].checkedBy, `${runId}_hcth`);
  assert.equal(withExtra.revision, ++revision);
  const extraUrl = `${url}/extras/${withExtra.extras[0]._id}`;
  const replacement = { ...extra, equipmentName: 'Màn hình đã đối chiếu nhãn' };
  const corrected = expectStatus(await request('PATCH', extraUrl, {
    token: hcthToken, body: { ...replacement, expectedRevision: revision },
  }), 200, 'correct an extra item while the inventory is open');
  assert.equal(corrected.extras[0].equipmentName, replacement.equipmentName);
  assert.equal(corrected.revision, ++revision);
  const mistaken = expectStatus(await post(`${url}/extras`, {
    ...extra, equipmentCode: `MISTAKE-${runId}`, expectedRevision: revision,
  }), 201, 'record a second unlisted asset');
  assert.equal(mistaken.revision, ++revision);
  const mistakenId = mistaken.extras.find((item) => item.equipmentCode !== extra.equipmentCode)._id;
  const removed = expectStatus(await post(`${url}/extras/${mistakenId}/remove`, { expectedRevision: revision }), 200,
    'remove a wrongly counted extra before sign-off');
  assert.equal(removed.extras.length, 1);
  assert.equal(removed.revision, ++revision);
  // A concurrent workflow reserves an asset after the physical check, before closing.
  await Equipment.updateOne({ code: reserved.code }, { $set: {
    workflowReservation: { type: 'REPAIR', workflowId: new mongoose.Types.ObjectId(), reservedAt: new Date() },
  } });
  await Equipment.updateOne({ code: transferred.code }, { $set: { department: deptB } });
  expectStatus(await close(revision, userToken), 403, 'regular accounts cannot close an inventory');
  const closeStart = Date.now();
  const closeResponses = await Promise.all([close(revision), close(revision)]);
  assert.equal(closeResponses.filter(response => response.status === 200).length, 1, 'exactly one concurrent completion commits');
  assert.ok(closeResponses.some(response => [400, 409].includes(response.status)), 'the stale completion is rejected');
  const closed = closeResponses.find(response => response.status === 200).data;
  assert.equal(closed.status, S.completed);
  assert.equal(closed.completedBy, `${runId}_hcth`);
  assert.equal(closed.inventoryMode, 'quantity');
  assert.ok(closed.items.every(entry => entry.presence === 'unchecked' && !entry.actualStatus));
  assert.equal(closed.extras[0].equipmentCode, extra.equipmentCode);
  const closedMs = Date.now() - closeStart;
  expectStatus(await close(revision), 400, 'cannot apply the same count twice');
  assert.equal(await Equipment.countDocuments({ 'history.sourceId': `inventory:${audit._id}` }), 0);
  assert.equal(await Equipment.countDocuments({ code: { $in: [missing.code, reserved.code] }, condition: 92, status: S.good }), 2);
  assert.equal(await Equipment.countDocuments({ code: extra.equipmentCode }), 0);
  assert.equal(await Equipment.countDocuments({ code: transferred.code, department: deptB, condition: 92 }), 1);

  const originalRetry = expectStatus(await post(audits, meta), 200, 'retry after sign-off returns original snapshot');
  assert.equal(originalRetry._id, audit._id);
  assert.equal(originalRetry.items.length, size);
  const repeat = { ...meta, recountOf: audit._id, title: 'Kiểm kê lại' };
  expectStatus(await post(audits, { ...repeat, department: deptB }), 409, 'a recount cannot switch departments');
  const recounts = await Promise.all([post(audits, repeat), post(audits, repeat, secondCounter)]);
  assert.deepEqual(recounts.map(response => response.status).sort(), [200, 201], 'recount retries share one successor');
  const successor = recounts[0].data;
  assert.equal(successor._id, recounts[1].data._id);
  assert.notEqual(successor._id, audit._id);
  assert.equal(successor.recountOf, audit._id);
  assert.equal(successor.status, S.inventoryOpen);
  assert.equal(successor.items.length, size - 1, 'recount takes a new catalog snapshot');
  assert.equal(await mongoose.connection.db.collection('auditlogs').countDocuments({ action: 'TẠO MỚI', entityId: successor._id }), 1);
  await User.updateOne({ username: `${runId}_counter2` }, { $set: { isActive: false } });
  const selected = { ...meta, items: fixtures.slice(0, 2).map(row => ({
    equipmentCode: row.code, equipmentName: row.name, department, actualStatus: S.good,
  })) };
  const subset = expectStatus(await post(audits, selected), 201, 'a selected count stays distinct from the whole department');
  assert.notEqual(subset._id, audit._id);
  assert.equal(subset.items.length, 2);
  assert.equal(expectStatus(await post(audits, { ...selected, items: selected.items.toReversed() }), 200, 'order-independent subset retry')._id, subset._id);

  // Existing signed minutes predate the per-row physical-check markers.
  const legacy = { title: 'Biên bản cũ', period: '2025', department: deptA, status: S.completed,
    items: [deptA, deptB].map((unit, i) => ({
      equipmentCode: `LEGACY-${i}`, equipmentName: `Legacy ${i}`, department: unit, actualStatus: S.good,
    })),
  };
  const { insertedId } = await mongoose.connection.db.collection('inventoryaudits').insertOne({ ...legacy });
  const legacyPeriod = { department: deptA, period: legacy.period, title: 'Kiểm kê toàn đơn vị' };
  expectStatus(await post(audits, legacyPeriod), 409, 'unmarked historical scope needs explicit review');
  const afterReview = expectStatus(await post(audits, { ...legacyPeriod, reviewedPreviousReports: true }), 201, 'reviewed legacy reports remain separate');
  assert.notEqual(afterReview._id, insertedId.toString());
  assert.equal(expectStatus(await post(audits, legacyPeriod), 200, 'retry of a reviewed campaign reuses the created report')._id, afterReview._id);
  const list = async (token) => expectStatus(await request('GET', audits, { token }), 200, 'list minutes');
  const legacyHcth = (await list(hcthToken)).find((entry) => entry._id === insertedId.toString());
  assert.equal(legacyHcth?.items.length, 2);
  assert.equal(legacyHcth.status, S.completed);
  const regular = await list(userToken);
  assert.ok(!regular.some((entry) => entry._id === audit._id), 'other departments cannot see the new count');
  assert.ok(!regular.some((entry) => entry.items.some((item) => item.department !== deptA)), 'no mixed-department detail leakage');
  const legacyDraft = await mongoose.connection.db.collection('inventoryaudits').insertOne({
    ...legacy, status: 'Đang kiểm kê', items: [{
      equipmentCode: fixtures[2].code, equipmentName: fixtures[2].name, department,
      actualStatus: S.good, condition: 100,
    }], department,
  });
  expectStatus(await request('PUT', `${audits}/${legacyDraft.insertedId}`, {
    token: hcthToken, body: { expectedRevision: 0, status: S.completed },
  }), 409, 'prefilled legacy draft rows require explicit physical confirmation');
  console.log(`Year-end inventory PASS: ${size} physical checks; verification + close ${Date.now() - checkedAtStart}ms; close ${closedMs}ms`);
}

async function checkInventoryCustody({ inventoryId, disposalId, hcthToken, directorToken, userToken, otherToken }) {
  const { insertedId: oldId } = await mongoose.connection.db.collection('inventoryaudits').insertOne({
    department: 'Cửa Lò - Phòng Kỹ thuật', title: 'Hồ sơ kiểm kê đã ký trước đây', period: '2024',
    status: S.completed, items: [],
  });
  const { insertedId: openId } = await mongoose.connection.db.collection('inventoryaudits').insertOne({
    department: deptA, title: 'Chờ kiểm kê', period: '2026', status: S.inventoryOpen, items: [],
  });
  const handoff = { signedReference: 'Sổ 01 / trang 12', hcthLocation: 'Tủ HCTH A', accountingDepartment: deptB, signedCopyHandedOver: true };
  const receipt = { accountingLocation: 'Tủ KT B', signedCopyReceived: true };
  const send = (url, token, body) => request('POST', url, { token, body });
  expectStatus(await send(`/api/inventory/audits/${openId}/handoff`, hcthToken, handoff), 409, 'only closed files can be handed off');
  for (const [kind, id, years] of [['audits', inventoryId, 5], ['disposals', disposalId, 10], ['audits', oldId.toString(), 5]]) {
    const listUrl = `/api/inventory/${kind}`;
    const url = `${listUrl}/${id}`;
    const list = async (token) => expectStatus(await request('GET', listUrl, { token }), 200, 'archive list').find(row => row._id === id);
    const before = await list(hcthToken);
    assert.ok(before && !before.custody);
    assert.ok(!await list(otherToken), 'unassigned accounting cannot read an unrelated department file');
    expectStatus(await send(`${url}/receipt`, otherToken, receipt), 404, 'receipt requires actual handoff');
    expectStatus(await send(`${url}/handoff`, directorToken, handoff), 403, 'approval does not grant custody signing');
    expectStatus(await send(`${url}/handoff`, hcthToken, { ...handoff, accountingDepartment: 'Bến Thủy - Phòng Kế toán nghiệp vụ' }), 400, 'cannot hand off to unrelated branch');
    expectStatus(await send(`${url}/handoff`, hcthToken, { ...handoff, signedCopyHandedOver: false }), 400, 'explicit signed-copy confirmation is required');
    const start = Date.now();
    const reference = { ...handoff, signedReference: `${kind}/${id}` };
    const [first, duplicate] = await Promise.all([send(`${url}/handoff`, hcthToken, reference), send(`${url}/handoff`, hcthToken, reference)]);
    const sent = expectStatus(first, 200, 'HCTH registers physical handoff');
    assert.deepEqual(expectStatus(duplicate, 200, 'same handoff retry is idempotent'), sent);
    assert.equal(sent.receivedAt, undefined);
    assert.ok(Date.parse(sent.sentAt) >= start);
    const assigned = await list(otherToken);
    assert.equal(assigned.custody.signedReference, reference.signedReference);
    const deadline = new Date(assigned.completedDate || assigned.custody.sentAt);
    deadline.setFullYear(deadline.getFullYear() + years);
    assert.equal(new Date(assigned.retentionUntil).getTime(), deadline.getTime());
    expectStatus(await send(`${url}/handoff`, hcthToken, { ...reference, hcthLocation: 'Ghi đè' }), 409, 'cannot overwrite a recorded handoff');
    expectStatus(await send(`${url}/receipt`, userToken, receipt), 403, 'non-accounting cannot acknowledge receipt');
    expectStatus(await send(`${url}/receipt`, hcthToken, receipt), 403, 'HCTH cannot acknowledge receipt on behalf of accounting');
    expectStatus(await send(`${url}/receipt`, otherToken, { ...receipt, signedCopyReceived: false }), 400, 'physical receipt requires explicit confirmation');
    const [r1, r2] = await Promise.all([send(`${url}/receipt`, otherToken, receipt), send(`${url}/receipt`, otherToken, receipt)]);
    const received = expectStatus(r1, 200, 'selected accounting department signs for the copy');
    assert.deepEqual(expectStatus(r2, 200, 'same receipt retry is idempotent'), received);
    assert.ok(Date.parse(received.receivedAt) >= Date.parse(sent.sentAt));
    assert.equal(received.receivedBy, `${runId}_other`);
    assert.equal(received.accountingLocation, receipt.accountingLocation);
    expectStatus(await send(`${url}/receipt`, otherToken, { ...receipt, accountingLocation: 'Lưu sai vị trí' }), 409, 'cannot rewrite recorded receipt');
    assert.equal(await mongoose.connection.db.collection('auditlogs').countDocuments({ entityId: id, details: { $regex: 'bản giấy có ký' } }), 2);
  }
}

async function run() {
  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;

  assert.equal(mongoose.connection.db.databaseName, dbName);
  expectStatus(await request('GET', '/health/ready'), 200, 'server is ready before E2E writes');
  await seedUsers();
  await seedRegisteredAttachments();

  const invalidLogin = await request('POST', '/api/auth/login', { body: { username: 'missing', password } });
  expectStatus(invalidLogin, 401, 'invalid login is rejected');

  const adminToken = await login(`${runId}_admin`);
  const hcthToken = await login(`${runId}_hcth`);
  const directorToken = await login(`${runId}_director`);
  const deputyToken = await login(`${runId}_deputy`);
  const managerToken = await login(`${runId}_manager`);
  const userToken = await login(`${runId}_user`);
  const otherToken = await login(`${runId}_other`);
  const annualYear = new Date().getFullYear() + 1;
  const realNoticeAttachment = await uploadPdf(hcthToken, `notice-${runId}.pdf`);
  const currentIdentity = expectStatus(
    await request('GET', '/api/auth/me', { token: userToken }),
    200,
    'authenticated user refreshes its current database identity',
  );
  assert.equal(currentIdentity.role, 'USER');
  assert.equal(currentIdentity.department, deptA);

  expectStatus(
    await request('POST', '/api/procurements', {
      token: otherToken,
      body: {
        title: 'Không được chiếm tệp của đơn vị khác',
        reason: 'Kiểm thử cách ly tệp đính kèm',
        requesterName: 'E2E Other User',
        procurementType: 'Đột xuất',
        attachment: realNoticeAttachment,
        items: [{ name: 'Thiết bị thử', unit: 'Cái', quantity: 1, estimatedPrice: 1000 }],
      },
    }),
    400,
    'a department cannot claim an attachment uploaded by another department',
  );

  expectStatus(await request('GET', '/api/users', { token: userToken }), 403, 'USER cannot list accounts');
  const users = expectStatus(await request('GET', '/api/users', { token: adminToken }), 200, 'ADMIN lists accounts');
  assert.ok(users.every((item) => !('password' in item)), 'account list does not expose password hashes');
  const managedUser = expectStatus(
    await request('POST', '/api/users', {
      token: adminToken,
      body: {
        username: `${runId}_managed`,
        accessReason: 'Phân công ban đầu cho đơn vị kiểm thử',
        password: 'Temp!Pass2026',
        fullName: 'E2E Managed Account',
        role: 'USER',
        department: deptB,
      },
    }),
    201,
    'ADMIN creates managed account',
  );
  assert.equal(managedUser.username, `${runId}_managed`, 'managed account has username');
  assert.ok(!('password' in managedUser), 'created account does not expose password hash');
  assert.equal(managedUser.mustChangePassword, true, 'new account must rotate its temporary password');
  const temporaryLogin = await loginWithPassword(`${runId}_managed`, 'Temp!Pass2026');
  assert.equal(temporaryLogin.user.mustChangePassword, true, 'login reports required password rotation');
  expectStatus(
    await request('GET', '/api/equipments', { token: temporaryLogin.token }),
    403,
    'temporary password session cannot use business APIs',
  );
  const concurrentPasswordChanges = await Promise.all([
    request('POST', '/api/auth/change-password', {
      token: temporaryLogin.token,
      body: { currentPassword: 'Temp!Pass2026', newPassword: 'Own!Password2026A' },
    }),
    request('POST', '/api/auth/change-password', {
      token: temporaryLogin.token,
      body: { currentPassword: 'Temp!Pass2026', newPassword: 'Own!Password2026B' },
    }),
  ]);
  assert.equal(
    concurrentPasswordChanges.filter((response) => response.status === 200).length,
    1,
    'only one concurrent password change succeeds',
  );
  assert.ok(
    concurrentPasswordChanges.some((response) => [401, 409].includes(response.status)),
    'losing concurrent password change is rejected',
  );
  const ownedPassword = concurrentPasswordChanges[0].status === 200
    ? 'Own!Password2026A'
    : 'Own!Password2026B';
  expectStatus(
    await request('GET', '/api/equipments', { token: temporaryLogin.token }),
    401,
    'password change revokes the previous session',
  );
  const ownedLogin = await loginWithPassword(`${runId}_managed`, ownedPassword);
  assert.equal(ownedLogin.user.mustChangePassword, false, 'rotated password unlocks normal login');
  const editedManagedUser = expectStatus(
    await request('PUT', `/api/users/${managedUser._id}`, {
      token: adminToken,
      body: { fullName: 'E2E Managed Account Updated', role: 'USER', department: deptB, isActive: true },
    }),
    200,
    'ADMIN updates managed account',
  );
  const resetManagedPassword = body => request('PUT', `/api/users/${managedUser._id}/password`, { token: adminToken, body });
  expectStatus(await resetManagedPassword({ password: 'Reset!Pass2026' }), 400, 'password reset requires the administrator’s account snapshot');
  expectStatus(
    await resetManagedPassword({ password: 'Reset!Pass2026', expectedUpdatedAt: editedManagedUser.updatedAt }),
    200,
    'ADMIN resets managed account password',
  );
  expectStatus(
    await request('GET', '/api/equipments', { token: ownedLogin.token }),
    401,
    'administrator reset revokes the existing user session',
  );
  const managedLogin = await loginWithPassword(`${runId}_managed`, 'Reset!Pass2026');
  assert.ok(managedLogin.token, 'managed account can login after password reset');
  assert.equal(managedLogin.user.mustChangePassword, true, 'administrator reset requires another password rotation');
  expectStatus(await request('PUT', `/api/users/${managedUser._id}`, {
    token: adminToken, body: { department: deptA },
  }), 400, 'transferring access requires a reason');
  expectStatus(await request('PUT', `/api/users/${managedUser._id}`, {
    token: adminToken, body: { department: deptA, accessReason: 'Điều động thử', expectedUpdatedAt: '2020-01-01T00:00:00.000Z' },
  }), 409, 'stale account form cannot overwrite a newer permission change');
  const personalAccess = { isNamedAccount: true, accessReason: 'Giao kiểm đếm cho cá nhân' };
  const editManaged = body => request('PUT', `/api/users/${managedUser._id}`, { token: adminToken, body });
  expectStatus(await editManaged(personalAccess), 400, 'personal handover needs a new private password');
  expectStatus(await editManaged({ ...personalAccess, namedAccountPassword: 'Reset!Pass2026' }), 400, 'shared password cannot become personal password');
  const firstOwner = expectStatus(await editManaged({ ...personalAccess, namedAccountPassword: 'Personal!Test2026' }), 200, 'admin can hand an account to a named counter');
  expectStatus(await request('GET', '/api/auth/me', { token: managedLogin.token }), 401, 'personal handover revokes the previous session');
  await loginWithPassword(`${runId}_managed`, 'Reset!Pass2026', 401);
  const personalLogin = await loginWithPassword(`${runId}_managed`, 'Personal!Test2026');
  assert.equal(personalLogin.user.isNamedAccount, true);
  assert.equal(personalLogin.user.mustChangePassword, true);
  expectStatus(await editManaged({
    fullName: 'E2E Second Named Owner', namedAccountPassword: 'Second!Test2026', accessReason: 'Bàn giao tài khoản cho người kế nhiệm',
  }), 200, 'admin can transfer a named account to a new owner');
  expectStatus(await resetManagedPassword({
    password: 'Stale!Test2026', expectedUpdatedAt: firstOwner.updatedAt,
  }), 409, 'password reset opened for the old owner cannot replace the new owner’s credential');
  expectStatus(await resetManagedPassword({ password: 'Stale!Test2026', expectedUpdatedAt: null }), 409, 'missing legacy timestamp only matches an actual legacy account');
  const secondOwner = await loginWithPassword(`${runId}_managed`, 'Second!Test2026');
  assert.equal(secondOwner.user.fullName, 'E2E Second Named Owner');
  expectStatus(
    await request('PUT', `/api/users/${managedUser._id}`, {
      token: adminToken,
      body: { isActive: false, accessReason: 'Tạm ngừng phân công thử nghiệm' },
    }),
    200,
    'ADMIN locks managed account',
  );
  await loginWithPassword(`${runId}_managed`, 'Second!Test2026', 401);
  const reactivated = expectStatus(await editManaged({ isActive: true, accessReason: 'Kết thúc tạm ngừng' }), 200, 'reactivate the same person');
  assert.ok(reactivated.inventoryIdentityVersion > firstOwner.inventoryIdentityVersion, 'reactivation requires a new inventory assignment');
  expectStatus(await request('GET', '/api/auth/me', { token: secondOwner.token }), 401, 'reactivation does not renew a previous session');
  expectStatus(await editManaged({ role: 'HCTH', accessReason: 'Bổ nhiệm HCTH' }), 400, 'operational role requires a private password handover');
  expectStatus(await editManaged({ role: 'HCTH', accessReason: 'Bổ nhiệm HCTH', namedAccountPassword: 'Officer!Test2026' }), 200, 'administrator completes private handover for HCTH');
  await loginWithPassword(`${runId}_managed`, 'Second!Test2026', 401);
  const officerLogin = await loginWithPassword(`${runId}_managed`, 'Officer!Test2026');
  assert.equal(officerLogin.user.mustChangePassword, true);
  assert.equal(officerLogin.user.role, 'HCTH');
  expectStatus(
    await request('DELETE', `/api/users/${managedUser._id}`, { token: adminToken, body: { accessReason: 'Kết thúc kiểm thử' } }),
    200,
    'ADMIN deletes managed account',
  );
  const accessAudit = await mongoose.connection.db.collection('auditlogs').findOne({
    entityId: managedUser.username, details: /Tạm ngừng phân công thử nghiệm/,
  });
  assert.equal(accessAudit.user, `${runId}_admin`);
  assert.match(accessAudit.details, /Hoạt động → Đã khóa/);

  expectStatus(await request('GET', '/api/equipments'), 401, 'equipment list requires auth');
  expectStatus(
    await request('POST', '/api/equipments', {
      token: userToken,
      body: { name: 'Không được tạo', department: deptA },
    }),
    403,
    'USER cannot create equipment',
  );

  const manualRegistration = {
    requestId: randomUUID(), name: `Máy tính E2E ${runId}`, specs: 'Core i5, 16GB RAM',
    department: deptA, purchaseYear: 2026, price: 12000000, typeCode: 'MT',
  };
  const register = body => request('POST', '/api/equipments', { token: hcthToken, body });
  const simultaneous = await Promise.all([register(manualRegistration), register(manualRegistration)]);
  assert.deepEqual(simultaneous.map(result => result.status).sort(), [200, 201]);
  const equipment = expectStatus(simultaneous.find(result => result.status === 201), 201, 'HCTH creates equipment');
  const replayedAsset = expectStatus(simultaneous.find(result => result.status === 200), 200, 'retry returns existing asset');
  assert.equal(replayedAsset._id, equipment._id);
  assert.ok(!('manualCreationDigest' in replayedAsset) && !('manualCreationDigest' in equipment));
  expectStatus(await register({ ...manualRegistration, name: 'Nội dung khác' }), 409, 'reject changed registration retry');
  assert.equal(equipment.code, 'CNT-TB-VPC-HCTH-001');
  const reservedCode = expectStatus(await request('POST', '/api/equipments', {
    token: hcthToken, body: { code: 'CNT-TB-VPC-HCTH-999', name: 'Mã nhập tay', department: deptA },
  }), 400, 'manual creation cannot set its own equipment identifier');
  assert.ok(reservedCode.errors.some(error => error.path === 'code'));
  const otherDepartmentAsset = expectStatus(await request('POST', '/api/equipments', {
    token: hcthToken, body: { name: 'Ghế kế toán', department: deptB },
  }), 201, 'a second department has its own equipment sequence');
  assert.equal(otherDepartmentAsset.code, 'CNT-TB-VPC-TCKT-001');
  const profileUrl = `/api/equipments/${encodeURIComponent(equipment.code)}/profile`;
  const directory = '/api/equipments/locations/directory';
  const room = { id: 'BT-02', site: 'Bến Thủy', building: 'Nhà A', floor: '2', room: 'Hội trường', active: true,
    effectiveOn: '2024-01-01', reference: 'Biên bản tiếp nhận địa điểm' };
  expectStatus(await request('POST', directory, { token: userToken, body: room }), 403, 'physical location maintenance restricted to HCTH');
  expectStatus(await request('POST', directory, { token: hcthToken, body: room }), 201, 'create physical location');
  const { id: roomId, ...roomVersion } = room;
  const rename = { ...roomVersion, room: 'Phòng họp', effectiveOn: '2025-01-01', expectedRevision: 1, reference: 'Quyết định đổi tên' };
  expectStatus(await request('PUT', directory + '/' + roomId, { token: hcthToken, body: rename }), 200, 'record dated room rename');
  expectStatus(await request('PUT', directory + '/' + roomId, { token: hcthToken, body: rename }), 409, 'stale room revision rejected');
  const originalRoom = expectStatus(await request('GET', directory + '?on=2024-12-31', { token: userToken }), 200, 'lookup past physical room');
  assert.equal(originalRoom.find(row => row.id === roomId)?.room, 'Hội trường');
  const fieldEvidence = {
    expectedRevision: 0, typeCode: 'MT', values: { serial: runId, ram: '16 GB', tagLocation: deptA },
    source: 'Nhãn máy tại phòng', assessment: 'VERIFIED', observedOn: new Date().toISOString().slice(0, 10),
    tagStatus: 'VERIFIED', scannedCode: equipment.code, locationId: roomId,
  };
  const photoForm = new FormData();
  const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l3kAAAAASUVORK5CYII=', 'base64');
  photoForm.append('file', new Blob([pixel], { type: 'image/png' }), 'fixture.png');
  const photoUpload = await fetch(baseUrl + '/api/upload', { method: 'POST', headers: { Authorization: 'Bearer ' + hcthToken }, body: photoForm });
  assert.equal(photoUpload.status, 200);
  const { url: photoUrl } = await photoUpload.json();
  expectStatus(await request('PUT', profileUrl, { token: userToken, body: fieldEvidence }), 403, 'department may read but cannot approve profile evidence');
  const saves = await Promise.all([1, 2].map(() => request('PUT', profileUrl, { token: hcthToken, body: { ...fieldEvidence, photos: [photoUrl] } })));
  assert.deepEqual(saves.map(r => r.status).sort(), [200, 409]);
  const updatedProfile = saves.find(r => r.status === 200).data.assetProfile;
  assert.equal(updatedProfile.revision, 1);
  assert.equal(updatedProfile.values.serial, runId);
  assert.equal(updatedProfile.values.tagLocation, 'Bến Thủy / Nhà A / 2 / Phòng họp');
  assert.equal(updatedProfile.values.locationId, roomId);
  assert.equal(updatedProfile.changes.filter(row => row.source === fieldEvidence.source).length, 1);
  assert.ok(updatedProfile.changes.some(row => row.assessment === 'REPORTED' && row.fields.some(field => field.key === 'typeCode')));
  expectStatus(await request('GET', photoUrl, { token: userToken }), 200, 'owning department reads equipment image');
  expectStatus(await request('GET', photoUrl, { token: otherToken }), 404, 'other department cannot read equipment image');
  const monitor = expectStatus(await request('POST', '/api/equipments', { token: hcthToken,
    body: { name: 'Màn hình E2E', department: deptA, typeCode: 'TV' } }), 201, 'register separate monitor');
  assert.equal(monitor.code, 'CNT-TB-VPC-HCTH-002', 'type and purchase year share the same department sequence');
  assert.equal(monitor.purchaseYear, null);
  const link = (code, typeCode, expectedRevision, parentCode) => request('PUT', `/api/equipments/${code}/profile`, {
    token: hcthToken, body: { ...fieldEvidence, typeCode, expectedRevision, tagStatus: undefined,
      values: { parentCode }, scannedCode: undefined, locationId: undefined },
  });
  expectStatus(await link(monitor.code, 'TV', 0, equipment.code), 200, 'attach existing monitor to computer');
  const compositionUrl = `/api/equipments/${equipment.code}/components`;
  const linked = expectStatus(await request('GET', compositionUrl, { token: userToken }), 200, 'view composition');
  assert.deepEqual(linked.components.map(row => row.code), [monitor.code]);
  expectStatus(await link(equipment.code, 'MT', 2, monitor.code), 409, 'reject recursive assembly');
  expectStatus(await link(monitor.code, 'TV', 1, ''), 200, 'detach monitor');
  const detached = expectStatus(await request('GET', compositionUrl, { token: hcthToken }), 200, 'view detached composition');
  assert.equal(detached.components.length, 0);
  const former = await Equipment.findOne({ code: equipment.code }).lean();
  assert.ok(former.assetProfile.changes.some(row => row.fields.some(field => field.key === 'component' && field.before === monitor.code && field.after === '')));
  const duplicateBulkCode = `${runId}-BULK-001`;
  expectStatus(
    await request('POST', '/api/equipments/bulk', {
      token: hcthToken,
      body: [
        { code: duplicateBulkCode, name: 'Bulk duplicate A', department: deptA, status: S.good },
        { code: duplicateBulkCode.toLowerCase(), name: 'Bulk duplicate B', department: deptA, status: S.good },
      ],
    }),
    409,
    'bulk equipment import rejects normalized duplicate codes before writing',
  );
  assert.equal(
    await Equipment.countDocuments({ name: { $in: ['Bulk duplicate A', 'Bulk duplicate B'] } }),
    0,
    'rejected bulk import writes no partial equipment rows',
  );
  const newBulkCode = `${runId}-BULK-NEW`;
  expectStatus(
    await request('POST', '/api/equipments/bulk', {
      token: hcthToken,
      body: [
        { code: newBulkCode, name: 'Bulk should roll back', department: deptA, status: S.good },
        { code: equipment.code.toLowerCase(), name: 'Bulk existing conflict', department: deptA, status: S.good },
      ],
    }),
    409,
    'bulk equipment import rejects a case-insensitive existing code before writing',
  );
  assert.equal(
    await Equipment.countDocuments({ code: newBulkCode }),
    0,
    'existing-code conflict does not insert earlier bulk rows',
  );
  expectStatus(
    await request('POST', '/api/equipments', {
      token: hcthToken,
      body: { name: 'Tài sản trạng thái sai', department: deptA, status: S.liquidated },
    }),
    400,
    'day-to-day equipment create cannot bypass disposal workflow',
  );

  const sameDeptEquipment = expectStatus(await request('GET', '/api/equipments', { token: userToken }), 200, 'USER lists own department equipment');
  assert.ok(sameDeptEquipment.some((item) => item.code === equipment.code), 'USER can see own department equipment');

  const otherDeptEquipment = expectStatus(await request('GET', '/api/equipments', { token: otherToken }), 200, 'other USER lists own department equipment');
  assert.ok(!otherDeptEquipment.some((item) => item.code === equipment.code), 'other department USER cannot see equipment');

  expectStatus(await request('GET', `/api/equipments/${equipment.code}`, { token: otherToken }), 403, 'department isolation blocks equipment detail');

  expectStatus(
    await request('POST', `/api/equipments/${equipment.code}/maintenance`, {
      token: hcthToken,
      body: { type: 'Bảo dưỡng', description: 'Bảo dưỡng định kỳ E2E' },
    }),
    410,
    'direct maintenance history is retired in favor of the approved workflow',
  );

  const repairRaceEquipment = expectStatus(
    await request('POST', '/api/equipments', {
      token: hcthToken,
      body: { name: 'Thiết bị tranh chấp sửa chữa E2E', department: deptA, status: S.good },
    }),
    201,
    'HCTH creates equipment for repair reservation race',
  );
  const repairRaceResponses = await Promise.all([
    request('POST', '/api/repairs', {
      token: userToken,
      body: {
        equipmentId: repairRaceEquipment._id,
        issue: 'Lỗi đồng thời A',
        requestType: 'Sửa chữa',
        requesterName: 'Người dùng E2E',
      },
    }),
    request('POST', '/api/repairs', {
      token: userToken,
      body: {
        equipmentId: repairRaceEquipment._id,
        issue: 'Lỗi đồng thời B',
        requestType: 'Sửa chữa',
        requesterName: 'Người dùng E2E',
      },
    }),
  ]);
  assert.deepEqual(
    repairRaceResponses.map((response) => response.status).sort((a, b) => a - b),
    [201, 409],
    'one equipment reservation admits exactly one concurrent repair request',
  );
  const repairRaceWinner = repairRaceResponses.find((response) => response.status === 201).data;
  expectStatus(
    await request('DELETE', `/api/repairs/${repairRaceWinner._id}?reason=${encodeURIComponent('Kết thúc kiểm thử tranh chấp')}`, {
      token: hcthToken,
    }),
    200,
    'archiving a pending repair releases its equipment reservation',
  );

  const departmentRaceEquipment = expectStatus(
    await request('POST', '/api/equipments', {
      token: hcthToken,
      body: { name: 'Thiết bị tranh chấp chuyển đơn vị E2E', department: deptA, status: S.good },
    }),
    201,
    'HCTH creates equipment for department reservation race',
  );
  const [departmentRaceRepair, departmentRaceMove] = await Promise.all([
    request('POST', '/api/repairs', {
      token: userToken,
      body: {
        equipmentId: departmentRaceEquipment._id,
        issue: 'Lỗi trong lúc chuyển đơn vị',
        requestType: 'Sửa chữa',
        requesterName: 'Người dùng E2E',
      },
    }),
    request('PUT', `/api/equipments/${departmentRaceEquipment.code}`, {
      token: hcthToken,
      body: { department: deptB },
    }),
  ]);
  assert.equal(
    [departmentRaceRepair.status, departmentRaceMove.status].filter((status) => status >= 200 && status < 300).length,
    1,
    'repair reservation and department transfer cannot both commit',
  );
  if (departmentRaceRepair.status === 201) {
    expectStatus(
      await request('DELETE', `/api/repairs/${departmentRaceRepair.data._id}?reason=${encodeURIComponent('Kết thúc kiểm thử chuyển đơn vị')}`, {
        token: hcthToken,
      }),
      200,
      'winning repair race can be archived safely',
    );
  }

  const repair = expectStatus(
    await request('POST', '/api/repairs', {
      token: userToken,
      body: {
        equipmentId: equipment._id,
        equipmentCode: equipment.code,
        equipmentName: equipment.name,
        issue: 'Không khởi động được',
        requestType: 'Sửa chữa',
        requesterName: 'Người dùng E2E',
      },
    }),
    201,
    'USER creates repair request',
  );

  expectStatus(
    await request('PUT', `/api/repairs/${repair._id}`, {
      token: managerToken,
      body: { status: S.accepted },
    }),
    403,
    'MANAGER cannot accept repair request',
  );

  const acceptedRepair = expectStatus(
    await request('PUT', `/api/repairs/${repair._id}`, {
      token: hcthToken,
      body: {
        status: S.accepted,
        hcthAssessment: 'Đúng thực tế',
        hcthProposal: 'Đề xuất sửa chữa',
      },
    }),
    200,
    'HCTH accepts and assesses repair request',
  );
  assertFutureDueDate(acceptedRepair, 'accepted repair request');
  expectStatus(
    await request('PUT', `/api/repairs/${repair._id}`, {
      token: deputyToken,
      body: { status: S.directorApproved },
    }),
    200,
    'DEPUTY_DIRECTOR approves repair request',
  );
  expectStatus(
    await request('PUT', `/api/repairs/${repair._id}`, {
      token: hcthToken,
      body: { status: S.repairing },
    }),
    200,
    'HCTH starts repair',
  );
  expectStatus(
    await request('PUT', `/api/equipments/${equipment.code}`, {
      token: hcthToken,
      body: { status: S.good },
    }),
    409,
    'generic equipment edit cannot close an active repair workflow',
  );
  const repairCompletion = {
    status: S.repaired,
    solution: 'Thay nguồn',
    cost: 450000,
    performedBy: 'Kỹ thuật E2E',
    completedDate: new Date().toISOString(),
    acceptance: {
      testedBy: 'Cán bộ HCTH E2E',
      receiverName: 'Người dùng E2E',
      technicalCondition: 'Thiết bị hoạt động bình thường',
      testResult: 'Đạt',
      acceptanceNote: 'Đã chạy thử và bàn giao đạt yêu cầu',
      acceptanceDate: new Date().toISOString(),
      attachment: '/uploads/repair-acceptance.pdf',
    },
  };
  const yesterday = new Date(Date.now() - 86400000).toISOString();
  expectStatus(await request('PUT', `/api/repairs/${repair._id}`, {
    token: hcthToken,
    body: { ...repairCompletion, completedDate: yesterday },
  }), 400, 'repair cannot finish before work starts');
  expectStatus(await request('PUT', `/api/repairs/${repair._id}`, {
    token: hcthToken,
    body: { ...repairCompletion, acceptance: { ...repairCompletion.acceptance, acceptanceDate: yesterday } },
  }), 400, 'repair acceptance cannot predate completion');
  expectStatus(await request('PUT', `/api/repairs/${repair._id}`, {
    token: hcthToken, body: repairCompletion,
  }), 200, 'HCTH completes repair');
  const equipmentAfterRepair = await Equipment.findOne({ code: equipment.code }).lean();
  assert.equal(equipmentAfterRepair.status, S.good, 'equipment returns to good status after repair');
  assert.ok(equipmentAfterRepair.history.some((event) => event.type === S.repair), 'equipment history includes repair event');

  const rejectedRepair = expectStatus(
    await request('POST', '/api/repairs', {
      token: userToken,
      body: {
        equipmentId: equipment._id,
        issue: 'Lỗi thử nghiệm luồng từ chối',
        requestType: 'Sửa chữa',
        requesterName: 'Người dùng E2E',
      },
    }),
    201,
    'USER creates repair request for rejection trace test',
  );
  expectStatus(
    await request('PUT', `/api/repairs/${rejectedRepair._id}`, {
      token: hcthToken,
      body: {
        status: S.accepted,
        hcthAssessment: 'Đúng thực tế',
        hcthProposal: 'Đề xuất xem xét',
      },
    }),
    200,
    'HCTH accepts repair request before rejection test',
  );
  expectStatus(
    await request('PUT', `/api/repairs/${rejectedRepair._id}`, {
      token: directorToken,
      body: { status: S.rejected },
    }),
    400,
    'repair rejection without reason is rejected',
  );
  const rejectedRepairResult = expectStatus(
    await request('PUT', `/api/repairs/${rejectedRepair._id}`, {
      token: directorToken,
      body: { status: S.rejected, rejectionReason: 'Cần bổ sung chẩn đoán và dự toán.' },
    }),
    200,
    'DIRECTOR rejects repair request with a reason',
  );
  assert.equal(rejectedRepairResult.rejectionReason, 'Cần bổ sung chẩn đoán và dự toán.');
  assert.equal(rejectedRepairResult.rejectedBy, `${runId}_director`);
  assert.ok(rejectedRepairResult.rejectedDate, 'repair rejection records a timestamp');

  const orphanRepair = await RepairRequest.create({
    reqCode: `SC-${runId}-ORPHAN`,
    equipmentCode: `${runId}-MISSING`,
    equipmentName: 'Thiết bị mồ côi E2E',
    department: deptA,
    issue: 'Hồ sơ cũ không còn tài sản chuẩn để liên kết',
    requestType: 'Sửa chữa',
    status: S.accepted,
    requestedBy: `${runId}_user`,
    requesterName: 'Người dùng E2E',
    requestedDate: new Date(),
    retentionUntil: new Date(Date.now() + 2 * 365 * 24 * 60 * 60 * 1000),
  });
  const rejectedOrphan = expectStatus(
    await request('PUT', `/api/repairs/${orphanRepair._id}`, {
      token: directorToken,
      body: {
        status: S.rejected,
        rejectionReason: 'Từ chối hồ sơ mồ côi để HCTH xử lý dữ liệu tồn.',
      },
    }),
    200,
    'DIRECTOR can reject a legacy orphan repair with a complete trace',
  );
  assert.equal(rejectedOrphan.status, S.rejected);
  expectStatus(
    await request('DELETE', `/api/repairs/${orphanRepair._id}?reason=${encodeURIComponent('Lưu trữ dữ liệu mồ côi E2E')}`, {
      token: hcthToken,
    }),
    200,
    'HCTH can archive a rejected orphan repair',
  );

  const procurementNotice = expectStatus(
    await request('POST', '/api/procurement-notices', {
      token: hcthToken,
      body: {
        targetYear: annualYear,
        title: `Thông báo nhu cầu mua sắm năm ${annualYear}`,
        content: 'Đề nghị các đơn vị lập BM.HCTH.05.01 đúng hạn.',
        attachment: realNoticeAttachment,
      },
    }),
    201,
    'HCTH creates annual procurement notice draft',
  );
  expectStatus(
    await request('GET', realNoticeAttachment, { token: hcthToken }),
    200,
    'HCTH can reopen its registered draft attachment',
  );
  expectStatus(
    await request('GET', realNoticeAttachment, { token: otherToken }),
    404,
    'department user cannot open a draft notice attachment by URL',
  );
  expectStatus(
    await request('PUT', `/api/procurement-notices/${procurementNotice._id}/issue`, {
      token: hcthToken,
      body: { issueDate: new Date().toISOString() },
    }),
    200,
    'HCTH issues annual procurement notice before deadline',
  );
  expectStatus(
    await request('GET', realNoticeAttachment, { token: otherToken }),
    200,
    'authenticated departments can reopen an issued notice attachment',
  );
  expectStatus(
    await request('POST', '/api/procurement-notices', {
      token: hcthToken,
      body: {
        targetYear: annualYear,
        title: 'Thông báo trùng năm',
        content: 'Không được tạo.',
        attachment: '/uploads/duplicate.pdf',
      },
    }),
    409,
    'annual procurement notice is unique by target year',
  );

  const lowCostProcurement = expectStatus(
    await request('POST', '/api/procurements', {
      token: userToken,
      body: {
        title: `Đề nghị mua máy in E2E ${runId}`,
        reason: 'Phục vụ công việc văn phòng',
        requesterName: 'Người dùng E2E',
        estimatedCost: 15000000,
        procurementType: 'Định kỳ',
        targetYear: annualYear,
        items: [{ name: 'Máy in laser', unit: 'Cái', quantity: 2, specs: 'In laser A4, kết nối mạng', estimatedPrice: 7500000 }],
      },
    }),
    201,
    'USER creates procurement request',
  );
  assert.equal(lowCostProcurement.procurementType, 'Định kỳ', 'procurement request stores annual type');
  assert.equal(lowCostProcurement.targetYear, annualYear, 'procurement request stores target year');
  assert.ok(lowCostProcurement.submissionDeadline, 'annual procurement request has 30/01 submission deadline');

  expectStatus(
    await request('PUT', `/api/procurements/${lowCostProcurement._id}`, {
      token: hcthToken,
      body: {
        status: S.planned,
        quotations: quotations().slice(0, 2),
        selectedSupplier: 'Nhà cung cấp A',
      },
    }),
    400,
    'appraisal rejects commercial documents before approval',
  );

  const plannedProcurement = expectStatus(
    await request('PUT', `/api/procurements/${lowCostProcurement._id}`, {
      token: hcthToken,
      body: {
        status: S.planned,
        hcthOpinion: 'Đủ điều kiện tổng hợp kế hoạch',
      },
    }),
    200,
    'HCTH appraises annual need without choosing a supplier',
  );
  assertFutureDueDate(plannedProcurement, 'planned procurement request');

  const highCostProcurement = expectStatus(
    await request('POST', '/api/procurements', {
      token: userToken,
      body: {
        title: `Đề nghị mua máy chủ E2E ${runId}`,
        reason: 'Nâng cấp hạ tầng',
        requesterName: 'Người dùng E2E',
        estimatedCost: 19_999_999, // client total is ignored
        items: [{ name: 'Máy chủ', quantity: 2, estimatedPrice: 10_000_000 }],
      },
    }),
    201,
    'USER creates high-cost procurement request',
  );
  assert.equal(highCostProcurement.estimatedCost, 20_000_000);
  const updateNeed = (id, token, status, fields = {}) => request('PUT', '/api/procurements/' + id, {
    token, body: { status, ...fields },
  });
  const submitCommercial = (id, token, fields) => request('POST', '/api/procurements/' + id + '/commercial', { token, body: fields });
  const decideContract = (id, token, decision, expectedRevision, fields = {}) => request('POST', '/api/procurements/' + id + '/contract-decision', {
    token, body: { decision, expectedRevision, ...fields },
  });
  const appraisal = { hcthOpinion: 'Nhu cầu và dự toán hợp lý.' };
  const offer = { expectedRevision: 0, selectedSupplier: 'Nhà cung cấp A', contractNumber: 'HĐ-E2E-01', contractAttachment: '/uploads/contract-e2e.pdf' };
  expectStatus(await updateNeed(highCostProcurement._id, hcthToken, S.planned, appraisal), 200, '20M appraisal precedes contract');
  expectStatus(await submitCommercial(highCostProcurement._id, hcthToken, offer), 409, 'supplier selection requires plan approval');
  const legacyPlan = expectStatus(await request('POST', '/api/procurement-plans', {
    token: hcthToken,
    body: { title: 'Kế hoạch đơn nguồn E2E', period: String(annualYear), planType: 'Đột xuất',
      sourceProcurements: [highCostProcurement._id], budgetSource: 'Chi phí hoạt động', reviewBasis: 'Nhu cầu đơn vị' },
  }), 201, 'assemble a single-source plan');
  const updateLegacyPlan = (token, status, fields = {}) => request('PUT', `/api/procurement-plans/${legacyPlan._id}`, {
    token, body: { status, ...fields },
  });
  expectStatus(await updateLegacyPlan(hcthToken, S.waitingApproval), 200, 'submit single-source plan');
  expectStatus(await updateLegacyPlan(directorToken, S.rejected, { rejectionReason: 'Điều chỉnh nhu cầu' }), 200,
    'director can return consolidated plan for revision');
  expectStatus(await request('DELETE', `/api/procurement-plans/${legacyPlan._id}`, { token: hcthToken }), 200,
    'archiving returned plan detaches the direct request');
  expectStatus(
    await request('PUT', `/api/procurements/${highCostProcurement._id}`, {
      token: directorToken,
      body: { status: S.rejected },
    }),
    400,
    'director must state a reason when rejecting direct procurement',
  );
  const rejectedProcurement = expectStatus(
    await request('PUT', `/api/procurements/${highCostProcurement._id}`, {
      token: directorToken,
      body: { status: S.rejected, rejectionReason: 'Cần điều chỉnh cấu hình và dự toán.' },
    }),
    200,
    'director rejects direct procurement with an actionable reason',
  );
  assert.equal(rejectedProcurement.rejectionReason, 'Cần điều chỉnh cấu hình và dự toán.');
  expectStatus(
    await request('PATCH', `/api/procurements/${highCostProcurement._id}/revise`, {
      token: otherToken,
      body: {
        title: highCostProcurement.title,
        reason: highCostProcurement.reason,
        requesterName: highCostProcurement.requesterName,
        items: highCostProcurement.items,
      },
    }),
    403,
    'another department cannot revise a rejected procurement request',
  );
  const resubmittedProcurement = expectStatus(
    await request('PATCH', `/api/procurements/${highCostProcurement._id}/revise`, {
      token: userToken,
      body: {
        title: `${highCostProcurement.title} - điều chỉnh`,
        reason: `${highCostProcurement.reason}; đã rà soát lại`,
        requesterName: highCostProcurement.requesterName,
        items: [{ name: 'Máy chủ', quantity: 1, estimatedPrice: 28000000 }],
      },
    }),
    200,
    'owning department revises and resubmits a rejected procurement request',
  );
  assert.equal(resubmittedProcurement.status, S.pending);
  assert.equal(resubmittedProcurement.estimatedCost, 28000000, 'server recalculates the revised total');

  // A separate request exercises the exact threshold with a delegated needs approval.
  const thresholdRequest = expectStatus(await request('POST', '/api/procurements', {
    token: userToken, body: { title: 'Hợp đồng đúng 20 triệu', reason: 'Mua máy', requesterName: 'Đơn vị sử dụng',
      items: [{ name: 'Máy kiểm tra hợp đồng', quantity: 1, estimatedPrice: 20_000_000 }] },
  }), 201, 'create request at contract boundary');
  const thresholdId = thresholdRequest._id;
  expectStatus(await updateNeed(thresholdId, hcthToken, S.planned, appraisal), 200, 'appraise threshold request');
  const needsDecision = expectStatus(await updateNeed(thresholdId, deputyToken, S.directorApproved), 200, 'authorized deputy approves need before contract');
  assert.equal(needsDecision.contractApprovedAt, undefined);
  expectStatus(await updateNeed(thresholdId, hcthToken, S.inProgress), 400, 'plan approval alone cannot start execution');
  for (const partial of [{}, { contractNumber: offer.contractNumber }, { contractAttachment: offer.contractAttachment }]) {
    expectStatus(await submitCommercial(thresholdId, hcthToken, {
      expectedRevision: 0, selectedSupplier: offer.selectedSupplier, quotations: quotations(), ...partial,
    }), 400, 'three quotes or a partial contract cannot substitute at 20M');
  }
  expectStatus(await submitCommercial(thresholdId, userToken, offer), 403, 'HCTH owns commercial submission');
  const submitted = expectStatus(await submitCommercial(thresholdId, hcthToken, offer), 200, 'HCTH submits version one');
  assert.equal(submitted.commercialRevision, 1);
  assert.equal(submitted.commercialRecordedDuringExecution, false);
  assert.ok(submitted.contractRetentionUntil > submitted.retentionUntil, 'contract has its own ten-year retention');
  expectStatus(await submitCommercial(thresholdId, hcthToken, offer), 409, 'retry does not create a duplicate submission');
  expectStatus(await updateNeed(thresholdId, hcthToken, S.inProgress), 400, 'unsigned contract cannot start execution');
  expectStatus(await decideContract(thresholdId, deputyToken, 'APPROVE', 1), 403, 'delegation for plan approval does not authorize contract signoff');
  expectStatus(await decideContract(thresholdId, directorToken, 'RETURN', 1, { reason: 'Điều chỉnh điều khoản' }), 200, 'director returns contract');
  const resubmitted = expectStatus(await submitCommercial(thresholdId, hcthToken, { ...offer, expectedRevision: 1, contractNumber: 'HĐ/lần 2' }), 200, 'HCTH resubmits corrected terms');
  assert.equal(resubmitted.contractReturns[0].contractNumber, offer.contractNumber);
  expectStatus(await decideContract(thresholdId, directorToken, 'APPROVE', 1), 409, 'stale browser cannot sign superseded version');
  const concurrentDecisions = await Promise.all([1, 2].map(() => decideContract(thresholdId, directorToken, 'APPROVE', 2)));
  assert.deepEqual(concurrentDecisions.map((result) => result.status).sort(), [200, 409], 'exactly one contract signoff commits');
  const approvedContract = concurrentDecisions.find((result) => result.status === 200).data;
  assert.equal(approvedContract.contractApprovedBy, runId + '_director');
  assert.equal(approvedContract.approvedBy, runId + '_deputy');
  assert.ok(approvedContract.contractRetentionUntil.startsWith(String(new Date(approvedContract.contractApprovedAt).getFullYear() + 10)));
  expectStatus(await submitCommercial(thresholdId, hcthToken, { ...offer, expectedRevision: 2 }), 409, 'signed evidence is immutable');
  const started = expectStatus(await updateNeed(thresholdId, hcthToken, S.inProgress), 200, 'signed procurement can start');
  assert.ok(started.executionStartedAt);
  expectStatus(await updateNeed(thresholdId, hcthToken, S.completed), 200, 'signed procurement completes');

  // Existing in-flight contracts keep their displayed supplier and scanned evidence.
  const legacyId = (await ProcurementRequest.create({
    title: 'Phiếu đang triển khai từ phiên bản cũ', department: deptA, reason: 'Đối chiếu hồ sơ',
    estimatedCost: 20_000_000, status: S.inProgress, selectedSupplier: offer.selectedSupplier,
    contractNumber: offer.contractNumber, contractAttachment: offer.contractAttachment,
    approvedDate: new Date(Date.now() - 5 * 86400000),
    items: [{ name: 'Thiết bị có hồ sơ giấy', quantity: 1, estimatedPrice: 20_000_000 }],
  }))._id.toString();
  expectStatus(await updateNeed(legacyId, hcthToken, S.completed), 400, 'legacy execution cannot silently inherit contract signoff');
  const legacyConfirmed = expectStatus(await submitCommercial(legacyId, hcthToken, offer), 200, 'confirm legacy documents without rewinding execution');
  assert.equal(legacyConfirmed.commercialRecordedDuringExecution, true);
  assert.equal(legacyConfirmed.legacyCommercial.contractAttachment, offer.contractAttachment);
  assert.equal(legacyConfirmed.contractApprovedAt, undefined);
  expectStatus(await decideContract(legacyId, directorToken, 'APPROVE', 1), 200, 'director explicitly confirms in-flight contract');
  expectStatus(await updateNeed(legacyId, hcthToken, S.completed), 200, 'reconciled legacy execution can continue');
  const pendingProcurement = expectStatus(
    await request('POST', '/api/procurements', {
      token: userToken,
      body: {
        title: `Đề nghị chưa thẩm định E2E ${runId}`,
        reason: 'Dùng để kiểm tra chặn lập kế hoạch sai trạng thái',
        requesterName: 'Người dùng E2E',
        estimatedCost: 5000000,
        items: [{ name: 'Thiết bị chờ', quantity: 1, estimatedPrice: 5000000 }],
      },
    }),
    201,
    'USER creates pending procurement request',
  );
  expectStatus(await request('GET', '/api/procurement-plans', { token: userToken }), 403, 'USER cannot read procurement plans');
  expectStatus(
    await request('POST', '/api/procurement-plans', {
      token: hcthToken,
      body: {
        title: `Kế hoạch sai trạng thái E2E ${runId}`,
        period: String(annualYear),
        sourceProcurements: [pendingProcurement._id],
        budgetSource: 'Chi phí hoạt động',
        reviewBasis: 'Nhu cầu đơn vị và hiện trạng tài sản',
      },
    }),
    400,
    'cannot create procurement plan from unplanned requests',
  );

  const risingId = pendingProcurement._id;
  expectStatus(await updateNeed(risingId, hcthToken, S.planned, appraisal), 200, 'appraise below-threshold need');
  expectStatus(await updateNeed(risingId, directorToken, S.directorApproved), 200, 'approve estimate before quotations');
  const crossingQuotes = quotations().map((q, i) => i === 0 ? { ...q, price: 20_000_000 } : q);
  const selectedAtThreshold = { selectedSupplier: offer.selectedSupplier, expectedRevision: 0, quotations: crossingQuotes };
  expectStatus(await submitCommercial(risingId, hcthToken, selectedAtThreshold), 400, 'selected quotation reaches contract threshold');
  const submittedCrossing = expectStatus(await submitCommercial(risingId, hcthToken, { ...offer, ...selectedAtThreshold }), 200,
    'low estimate with a 20M winning quotation stores both three quotes and contract');
  assert.equal(submittedCrossing.requiresContract, true);
  assert.equal(submittedCrossing.quotations.length, 3);
  expectStatus(await updateNeed(risingId, hcthToken, S.inProgress), 400, 'winning quotation governs execution signoff');
  expectStatus(await decideContract(risingId, directorToken, 'APPROVE', 1), 200, 'director authorizes threshold-crossing contract');
  expectStatus(await updateNeed(risingId, hcthToken, S.inProgress), 200, 'signed threshold-crossing contract proceeds');

  const procurementPlan = expectStatus(
    await request('POST', '/api/procurement-plans', {
      token: hcthToken,
      body: {
        title: `Kế hoạch mua sắm E2E ${runId}`,
        period: String(annualYear),
        planType: 'Định kỳ',
        targetYear: annualYear,
        sourceProcurements: [lowCostProcurement._id],
        budgetSource: 'Chi phí hoạt động năm kế hoạch',
        reviewBasis: 'Hiện trạng, kiểm kê và nhu cầu sử dụng',
        note: 'Kế hoạch kiểm thử tự động',
      },
    }),
    201,
    'HCTH creates procurement plan',
  );
  assert.equal(procurementPlan.status, S.draft);
  assert.equal(procurementPlan.planType, 'Định kỳ', 'procurement plan stores annual type');
  assert.equal(procurementPlan.targetYear, annualYear, 'procurement plan stores target year');
  assert.ok(procurementPlan.planningDeadline, 'annual procurement plan has 01/03 planning deadline');
  assert.equal(procurementPlan.items[0].specs, 'In laser A4, kết nối mạng', 'procurement plan carries item technical specs');
  assert.equal(procurementPlan.items[0].unit, 'Cái', 'procurement plan carries item unit');

  expectStatus(
    await request('PUT', `/api/procurement-plans/${procurementPlan._id}`, {
      token: managerToken,
      body: { status: S.waitingApproval },
    }),
    403,
    'MANAGER cannot update procurement plan status',
  );
  const submittedProcurementPlan = expectStatus(
    await request('PUT', `/api/procurement-plans/${procurementPlan._id}`, {
      token: hcthToken,
      body: { status: S.waitingApproval },
    }),
    200,
    'HCTH submits procurement plan',
  );
  assertFutureDueDate(submittedProcurementPlan, 'submitted procurement plan');
  expectStatus(
    await request('PUT', `/api/procurement-plans/${procurementPlan._id}`, {
      token: directorToken,
      body: { status: S.directorApproved },
    }),
    200,
    'DIRECTOR approves procurement plan',
  );
  const procurementAfterPlan = await ProcurementRequest.findById(lowCostProcurement._id).lean();
  assert.equal(procurementAfterPlan.status, S.directorApproved, 'procurement request follows approved plan status');
  expectStatus(await updateNeed(lowCostProcurement._id, hcthToken, S.inProgress), 400, 'approved plan still needs commercial submission');
  const lowOffer = { expectedRevision: 0, selectedSupplier: 'Nhà cung cấp A',
    quotations: quotations().map((q, i) => i === 1 ? { ...q, price: 25_000_000 } : q) };
  for (const invalid of [
    { quotations: quotations().slice(0, 2) },
    { quotations: quotations().map((q, i) => i === 2 ? { ...q, attachment: quotations()[0].attachment } : q) },
    { quotations: quotations().map((q, i) => i === 2 ? { ...q, supplier: quotations()[0].supplier } : q) },
    { selectedSupplier: 'Ngoài danh sách' },
  ]) {
    expectStatus(await submitCommercial(lowCostProcurement._id, hcthToken, { ...lowOffer, ...invalid }), 400, 'three independent, documented offers and an eligible selected supplier');
  }
  const selectedBelow = expectStatus(await submitCommercial(lowCostProcurement._id, hcthToken, lowOffer), 200, 'HCTH selects supplier after annual plan approval');
  assert.equal(selectedBelow.requiresContract, false, 'a non-selected high quote does not require a contract');


  expectStatus(
    await request('PUT', `/api/procurements/${lowCostProcurement._id}`, {
      token: hcthToken,
      body: { status: S.inProgress },
    }),
    200,
    'HCTH starts approved procurement',
  );
  expectStatus(
    await request('PUT', `/api/procurements/${lowCostProcurement._id}`, {
      token: hcthToken,
      body: { status: S.completed },
    }),
    200,
    'HCTH completes procurement',
  );
  const handoverPayload = {
    giverName: 'Cán bộ HCTH E2E',
    giverPosition: 'Chuyên viên HCTH',
    receiverName: 'Đơn vị nhận E2E',
    receiverPosition: 'Đại diện đơn vị sử dụng',
    supplier: 'Nhà cung cấp A',
    supplierPhone: '0900000000',
    accessories: 'Cáp nguồn, tài liệu hướng dẫn',
    warrantyMonths: 12,
    technicalCondition: 'Đủ số lượng, đúng chủng loại, hoạt động tốt',
    testResult: 'Đạt',
    usageGuidanceConfirmed: true,
    receiverCommitmentConfirmed: true,
    acceptanceNote: 'Nghiệm thu E2E đạt yêu cầu',
    handoverDate: new Date().toISOString(),
    handoverAttachment: '/uploads/procurement-handover.pdf',
    itemAcceptances: [{
      itemId: plannedProcurement.items[0]._id,
      acceptedQuantity: 2,
      typeCode: 'MI',
      condition: 'Mới 100%, chạy thử đạt',
      serialNumbers: ['E2E-001', 'E2E-002'],
    }],
  };
  const importRequest = (id, body) => request('POST', '/api/procurements/' + id + '/import', { token: hcthToken, body });
  const procurementDaysAgo = days => new Date(Date.now() - days * 86400000);
  expectStatus(await importRequest(lowCostProcurement._id, { ...handoverPayload, handoverDate: procurementDaysAgo(1).toISOString() }), 400,
    'handover cannot precede annual plan approval');
  // Isolate contract and execution chronology from the original needs approval date.
  await ProcurementRequest.updateOne({ _id: thresholdId }, {
    $set: { approvedDate: procurementDaysAgo(5), commercialSubmittedAt: procurementDaysAgo(4), contractApprovedAt: procurementDaysAgo(3) },
    $unset: { executionStartedAt: 1 },
  });
  const thresholdHandover = { ...handoverPayload, itemAcceptances: [{
    itemId: thresholdRequest.items[0]._id, acceptedQuantity: 1, condition: 'Mới', typeCode: 'MT',
  }] };
  const beforeSignoff = expectStatus(await importRequest(thresholdId, { ...thresholdHandover, handoverDate: procurementDaysAgo(4).toISOString() }), 400, 'handover cannot precede contract signoff');
  assert.match(beforeSignoff.message, /duyệt hợp đồng/);
  await ProcurementRequest.updateOne({ _id: thresholdId }, { $set: { executionStartedAt: procurementDaysAgo(2) } });
  expectStatus(await importRequest(thresholdId, { ...thresholdHandover, handoverDate: procurementDaysAgo(3).toISOString() }), 400, 'handover cannot precede execution');
  expectStatus(await importRequest(thresholdId, thresholdHandover), 200, 'signed contract accepts valid handover');
  const receivedComputer = await Equipment.findOne({ 'procurementSource.requestId': thresholdId }).lean();
  assert.equal(receivedComputer.assetProfile.typeCode, 'MT');
  assert.equal(inventorySnapshotItem(receivedComputer).countPolicy, 'individual',
    'accepted computer remains individually tracked even when its identifier contains no type');
  expectStatus(await importRequest(legacyId, {
    ...handoverPayload, handoverDate: procurementDaysAgo(1).toISOString(),
    itemAcceptances: [{ itemId: legacyConfirmed.items[0]._id, acceptedQuantity: 1, condition: 'Đạt' }],
  }), 200, 'today’s confirmation of a historical contract preserves genuine earlier handover dates');
  expectStatus(await importRequest(lowCostProcurement._id, handoverPayload), 200, 'HCTH imports completed procurement into equipment inventory');
  const importedEquipments = await Equipment.find({ 'procurementSource.requestId': lowCostProcurement._id })
    .sort({ 'procurementSource.unitIndex': 1 }).lean();
  assert.equal(importedEquipments.length, 2, 'procurement import creates one equipment per quantity');
  const serialOf = code => {
    assert.match(code, /^CNT-TB-VPC-HCTH-\d{3,}$/);
    return Number(code.split('-').at(-1));
  };
  assert.equal(serialOf(importedEquipments[1].code), serialOf(importedEquipments[0].code) + 1,
    'receipt assigns consecutive equipment codes in handover order');
  const repeatedReceipt = expectStatus(await importRequest(lowCostProcurement._id, handoverPayload), 200, 'receipt retry');
  assert.equal(repeatedReceipt.alreadyImported, true);
  assert.deepEqual(importedEquipments.map(row => row.assetProfile.values.serial).sort(), ['E2E-001', 'E2E-002']);
  assert.ok(importedEquipments.every(row => row.assetProfile.typeCode === 'MI'));
  assert.equal(importedEquipments[0].specs, 'In laser A4, kết nối mạng', 'procurement import carries item technical specs into equipment');
  assert.ok(importedEquipments[0].history.some((event) => event.type === 'Nghiệm thu mới'), 'procurement import records acceptance handover history');
  const procurementAfterImport = await ProcurementRequest.findById(lowCostProcurement._id).lean();
  assert.equal(procurementAfterImport.status, S.imported, 'procurement is marked imported after handover');
  assert.equal(procurementAfterImport.handover.receiverName, 'Đơn vị nhận E2E', 'procurement stores handover receiver');

  const maintenanceScheduledDate = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000);
  expectStatus(
    await request('POST', '/api/maintenance-plans', {
      token: userToken,
      body: {
        title: 'Không được tạo bảo dưỡng',
        period: '2026',
        items: [{ equipmentCode: equipment.code, equipmentName: equipment.name, content: 'Kiểm tra' }],
      },
    }),
    403,
    'USER cannot create maintenance plan',
  );

  const maintenanceDriftEquipment = expectStatus(
    await request('POST', '/api/equipments', {
      token: hcthToken,
      body: { name: 'Thiết bị lệch đơn vị bảo dưỡng E2E', department: deptA, status: S.good },
    }),
    201,
    'HCTH creates equipment for maintenance canonical validation',
  );
  assert.equal(serialOf(maintenanceDriftEquipment.code), serialOf(importedEquipments[1].code) + 1,
    'manual creation follows procurement codes in the same sequence and retry does not consume a number');
  const maintenanceDriftPlan = expectStatus(
    await request('POST', '/api/maintenance-plans', {
      token: hcthToken,
      body: {
        title: `Kế hoạch lệch dữ liệu E2E ${runId}`,
        period: `Năm ${maintenanceScheduledDate.getFullYear()}`,
        planYear: maintenanceScheduledDate.getFullYear(),
        estimatedBudget: 500000,
        budgetSource: 'Chi phí kiểm thử',
        latePlanningReason: 'Kiểm thử canonical sau mốc quý I',
        items: [{
          equipmentId: maintenanceDriftEquipment._id,
          content: 'Kiểm tra canonical',
          scheduledDate: maintenanceScheduledDate.toISOString(),
        }],
      },
    }),
    201,
    'HCTH creates maintenance draft before asset drift',
  );
  await Equipment.updateOne(
    { _id: maintenanceDriftEquipment._id },
    { $set: { department: deptB } },
  );
  expectStatus(
    await request('PUT', `/api/maintenance-plans/${maintenanceDriftPlan._id}`, {
      token: hcthToken,
      body: { status: S.waitingApproval },
    }),
    409,
    'maintenance submission rejects canonical department drift',
  );

  const maintenanceRejectedPlan = expectStatus(
    await request('POST', '/api/maintenance-plans', {
      token: hcthToken,
      body: {
        title: `Kế hoạch kiểm thử từ chối ${runId}`,
        period: `Năm ${maintenanceScheduledDate.getFullYear()}`,
        planYear: maintenanceScheduledDate.getFullYear(),
        estimatedBudget: 600000,
        budgetSource: 'Chi phí kiểm thử',
        latePlanningReason: 'Kiểm thử dấu vết từ chối',
        items: [{
          equipmentId: equipment._id,
          content: 'Kiểm thử từ chối',
          scheduledDate: maintenanceScheduledDate.toISOString(),
        }],
      },
    }),
    201,
    'HCTH creates maintenance plan for rejection trace',
  );
  expectStatus(
    await request('PUT', `/api/maintenance-plans/${maintenanceRejectedPlan._id}`, {
      token: hcthToken,
      body: { status: S.waitingApproval },
    }),
    200,
    'HCTH submits maintenance rejection test plan',
  );
  const rejectedMaintenance = expectStatus(
    await request('PUT', `/api/maintenance-plans/${maintenanceRejectedPlan._id}`, {
      token: directorToken,
      body: { status: 'Từ chối', rejectionReason: 'Điều chỉnh lại phạm vi bảo dưỡng' },
    }),
    200,
    'DIRECTOR rejects maintenance plan with immutable trace',
  );
  assert.equal(rejectedMaintenance.rejectedBy, `${runId}_director`);
  assert.ok(rejectedMaintenance.rejectedDate);
  assert.equal(rejectedMaintenance.rejectionHistory.length, 1);
  const revisedMaintenance = expectStatus(
    await request('PATCH', `/api/maintenance-plans/${maintenanceRejectedPlan._id}`, {
      token: hcthToken,
      body: { title: `${maintenanceRejectedPlan.title} - đã điều chỉnh` },
    }),
    200,
    'HCTH revises rejected maintenance plan',
  );
  assert.equal(revisedMaintenance.rejectionReason, undefined);
  assert.equal(revisedMaintenance.rejectionHistory.length, 1, 'revision preserves immutable rejection history');
  expectStatus(
    await request('DELETE', `/api/maintenance-plans/${maintenanceRejectedPlan._id}?reason=${encodeURIComponent('Kết thúc kiểm thử từ chối')}`, {
      token: hcthToken,
    }),
    200,
    'HCTH archives revised rejection test plan',
  );

  const maintenancePlan = expectStatus(
    await request('POST', '/api/maintenance-plans', {
      token: hcthToken,
      body: {
        title: `Kế hoạch bảo dưỡng E2E ${runId}`,
        period: `Năm ${maintenanceScheduledDate.getFullYear()}`,
        planYear: maintenanceScheduledDate.getFullYear(),
        estimatedBudget: 1000000,
        budgetSource: 'Chi phí bảo dưỡng thường xuyên',
        latePlanningReason: 'Dữ liệu kiểm thử được lập sau mốc quý I',
        items: [{
          equipmentId: equipment._id,
          content: 'Vệ sinh và kiểm tra nguồn',
          scheduledDate: maintenanceScheduledDate.toISOString(),
          manufacturerRecommendation: 'Bảo dưỡng định kỳ hằng năm',
        }, {
          equipmentId: String(importedEquipments[0]._id),
          content: 'Kiểm tra nguồn máy in',
          scheduledDate: maintenanceScheduledDate.toISOString(),
        }],
      },
    }),
    201,
    'HCTH creates maintenance plan',
  );
  const submittedMaintenancePlan = expectStatus(
    await request('PUT', `/api/maintenance-plans/${maintenancePlan._id}`, {
      token: hcthToken,
      body: { status: S.waitingApproval },
    }),
    200,
    'HCTH submits maintenance plan',
  );
  assertFutureDueDate(submittedMaintenancePlan, 'submitted maintenance plan');
  expectStatus(
    await request('PUT', `/api/maintenance-plans/${maintenancePlan._id}`, {
      token: directorToken,
      body: { status: S.directorApproved },
    }),
    200,
    'DIRECTOR approves maintenance plan',
  );
  const daysAgo = (days) => new Date(Date.now() - days * 86400000);
  const noticeBody = {
    noticeDate: daysAgo(3).toISOString(),
    attachment: '/uploads/maintenance-notice.pdf',
    note: 'Đã thông báo đơn vị sử dụng',
  };
  expectStatus(await request('POST', `/api/maintenance-plans/${maintenancePlan._id}/notice`, {
    token: hcthToken, body: noticeBody,
  }), 400, 'maintenance notice cannot predate the approval');
  // Simulate elapsed calendar days after approval only in this isolated fixture.
  await mongoose.connection.db.collection('maintenanceplans').updateOne(
    { _id: new mongoose.Types.ObjectId(maintenancePlan._id) },
    { $set: { approvedDate: daysAgo(4), 'items.$[].scheduledDate': new Date() } },
  );
  expectStatus(await request('POST', `/api/maintenance-plans/${maintenancePlan._id}/notice`, {
    token: hcthToken, body: { ...noticeBody, noticeDate: yesterday },
  }), 400, 'maintenance notice must precede the scheduled day by three days');
  expectStatus(
    await request('POST', `/api/maintenance-plans/${maintenancePlan._id}/notice`, {
      token: hcthToken,
      body: noticeBody,
    }),
    200,
    'HCTH records maintenance notice at least 3 days in advance',
  );
  const maintenanceCompletion = {
    result: 'Đã vệ sinh và kiểm tra nguồn, thiết bị hoạt động tốt',
    performedBy: 'Kỹ thuật E2E',
    completedDate: new Date().toISOString(),
    acceptance: {
      testedBy: 'Cán bộ HCTH E2E',
      receiverName: 'Người dùng E2E',
      technicalCondition: 'Hoạt động bình thường',
      testResult: 'Đạt',
      acceptanceNote: 'Nghiệm thu đạt yêu cầu',
      acceptanceDate: new Date().toISOString(),
      attachment: '/uploads/maintenance-acceptance.pdf',
    },
  };
  const maintenanceItemUrl = `/api/maintenance-plans/${maintenancePlan._id}/items/${maintenancePlan.items[0]._id}`;
  expectStatus(await request('PUT', maintenanceItemUrl, {
    token: hcthToken, body: { ...maintenanceCompletion, completedDate: yesterday },
  }), 400, 'maintenance work requires the full three-day notice');
  expectStatus(await request('PUT', maintenanceItemUrl, {
    token: hcthToken, body: { ...maintenanceCompletion, acceptance: { ...maintenanceCompletion.acceptance, acceptanceDate: yesterday } },
  }), 400, 'maintenance acceptance cannot predate completion');
  const failedItem = maintenancePlan.items[1];
  const failureUrl = `/api/maintenance-plans/${maintenancePlan._id}/items/${failedItem._id}`;
  const failure = {
    result: 'Dừng bảo dưỡng do hỏng nguồn',
    performedBy: 'Kỹ thuật E2E',
    completedDate: new Date().toISOString(),
    inspection: { testedBy: 'Cán bộ HCTH E2E', testResult: 'Không đạt' },
    repairIssue: 'Nguồn máy in không khởi động',
  };
  expectStatus(await request('PUT', failureUrl, {
    token: hcthToken, body: { ...failure, repairIssue: '' },
  }), 400, 'failed inspection requires a fault description');
  expectStatus(await request('PUT', failureUrl, {
    token: hcthToken, body: { ...failure, acceptance: maintenanceCompletion.acceptance },
  }), 400, 'cannot both accept and stop a maintenance item');
  const handoffs = await Promise.all([1, 2].map(() =>
    request('PUT', failureUrl, { token: hcthToken, body: failure })));
  for (const response of handoffs) {
    const handedOff = expectStatus(response, 200, 'concurrent failure handoff is retry-safe');
    assert.equal(handedOff.status, S.directorApproved, 'other item still needs maintenance');
    assert.equal(handedOff.items[1].status, 'Đã chuyển sửa chữa');
    assert.equal(handedOff.items[1].inspection.testResult, 'Không đạt');
    assert.equal(handedOff.items[1].acceptance?.testResult, undefined);
  }
  const repairsFromMaintenance = await RepairRequest.find({ originMaintenanceItemId: failedItem._id }).lean();
  expectStatus(await request('POST', `/api/maintenance-plans/${maintenancePlan._id}/notice`, {
    token: hcthToken, body: noticeBody,
  }), 409, 'a partially processed plan retains its original notification');
  assert.equal(repairsFromMaintenance.length, 1);
  const linkedRepair = repairsFromMaintenance[0];
  assert.equal(linkedRepair.issue, failure.repairIssue);
  assert.equal(linkedRepair.requestType, S.repair);
  const heldEquipment = await Equipment.findById(failedItem.equipmentId).lean();
  assert.equal(heldEquipment.workflowReservation.type, 'REPAIR');
  assert.equal(String(heldEquipment.workflowReservation.workflowId), String(linkedRepair._id));
  assert.equal(heldEquipment.status, S.poor);
  assert.equal(heldEquipment.history.filter(event => event.sourceId === `maintenance:${maintenancePlan._id}:${failedItem._id}`).length, 1);
  expectStatus(await request('PUT', `/api/repairs/${linkedRepair._id}`, {
    token: hcthToken, body: { status: S.accepted, hcthAssessment: 'Đúng thực tế', hcthProposal: 'Sửa bộ nguồn' },
  }), 200, 'HCTH can process the linked repair while other plan items remain open');
  const completedMaintenancePlan = expectStatus(await request('PUT', maintenanceItemUrl, {
    token: hcthToken, body: maintenanceCompletion,
  }), 200, 'HCTH completes and accepts one maintenance item');
  assert.equal(completedMaintenancePlan.items[0].status, S.maintenanceDone);
  expectStatus(await request('PUT', maintenanceItemUrl, {
    token: hcthToken, body: { ...maintenanceCompletion, acceptance: { ...maintenanceCompletion.acceptance, receiverName: 'Khác người nhận đã ký' } },
  }), 409, 'changing the signed acceptance cannot be treated as an identical retry');
  assert.equal(completedMaintenancePlan.status, 'Kết thúc có chuyển sửa chữa');
  expectStatus(await request('PUT', failureUrl, { token: hcthToken, body: failure }), 200, 'retry after plan closure is idempotent');
  expectStatus(await request('PUT', failureUrl, { token: hcthToken, body: maintenanceCompletion }), 409, 'cannot overwrite a handoff with successful acceptance');
  const equipmentAfterMaintenance = await Equipment.findById(equipment._id).lean();
  assert.ok(
    equipmentAfterMaintenance.history.some((event) => event.type === 'Bảo dưỡng'),
    'approved maintenance workflow adds equipment history',
  );

  expectStatus(
    await request('POST', '/api/inventory/audits', {
      token: hcthToken,
      body: {
        title: `Kiểm kê sai trạng thái ${runId}`,
        period: '2026',
        items: [{
          equipmentCode: equipment.code,
          equipmentName: equipment.name,
          department: deptA,
          actualStatus: S.liquidated,
          recommendation: 'Thanh lý',
        }],
      },
    }),
    400,
    'inventory cannot bypass the approved disposal workflow',
  );

  const inventoryAudit = expectStatus(
    await request('POST', '/api/inventory/audits', {
      token: hcthToken,
      body: {
        title: `Kiểm kê E2E ${runId}`,
        period: '2026',
        department: deptA,
        items: [{
          equipmentCode: equipment.code,
          equipmentName: equipment.name,
          department: deptA,
          actualStatus: S.poor,
          condition: 35,
          note: 'Thiết bị xuống cấp',
          recommendation: 'Thanh lý',
        }],
      },
    }),
    201,
    'HCTH creates inventory audit',
  );
  const equipmentBeforeAudit = await Equipment.findOne({ code: equipment.code }).lean();
  const updatedInventoryAudit = expectStatus(
    await request('PUT', `/api/inventory/audits/${inventoryAudit._id}/items/${encodeURIComponent(equipment.code)}/field-result`, {
      token: hcthToken,
      body: {
        expectedRevision: inventoryAudit.revision ?? 0,
        method: 'tag', tag: equipment.code, location: deptA, note: 'Đã đối chiếu tem tại phòng',
      },
    }),
    200,
    'HCTH updates one inventory result before completion',
  );
  assert.equal(updatedInventoryAudit.revision, 1, 'inventory result update advances the revision');
  expectStatus(
    await request('PUT', `/api/inventory/audits/${inventoryAudit._id}/items/${encodeURIComponent(equipment.code)}/field-result`, {
      token: hcthToken,
      body: {
        expectedRevision: inventoryAudit.revision ?? 0,
        method: 'tag', tag: equipment.code, location: deptA,
      },
    }),
    409,
    'stale inventory result update is rejected',
  );
  expectStatus(
    await request('PUT', `/api/inventory/audits/${inventoryAudit._id}`, {
      token: hcthToken,
      body: { status: S.completed, expectedRevision: updatedInventoryAudit.revision },
    }),
    200,
    'HCTH completes inventory audit',
  );
  expectStatus(
    await request('PUT', `/api/inventory/audits/${inventoryAudit._id}`, {
      token: hcthToken,
      body: { status: S.completed, expectedRevision: updatedInventoryAudit.revision },
    }),
    400,
    'completed inventory audit cannot be completed twice',
  );

  const equipmentAfterAudit = await Equipment.findOne({ code: equipment.code }).lean();
  assert.deepEqual(equipmentAfterAudit, equipmentBeforeAudit, 'closing an identified physical count preserves the catalog');

  await verifyYearEndInventory(hcthToken, userToken);

  const rejectedDisposalEquipment = expectStatus(
    await request('POST', '/api/equipments', {
      token: hcthToken,
      body: {
        name: `Thiết bị thử từ chối thanh lý ${runId}`,
        department: deptA,
        purchaseYear: 2026,
        typeCode: 'MT',
      },
    }),
    201,
    'HCTH creates equipment for disposal rejection trace test',
  );
  const rejectedDisposal = expectStatus(
    await request('POST', '/api/inventory/disposals', {
      token: hcthToken,
      body: { equipmentId: rejectedDisposalEquipment._id, reason: 'Kiểm thử luồng từ chối thanh lý' },
    }),
    201,
    'HCTH creates disposal request for rejection trace test',
  );
  expectStatus(
    await request('PUT', `/api/inventory/disposals/${rejectedDisposal._id}`, {
      token: directorToken,
      body: { status: S.rejected },
    }),
    400,
    'disposal rejection without reason is rejected',
  );
  const rejectedDisposalResult = expectStatus(
    await request('PUT', `/api/inventory/disposals/${rejectedDisposal._id}`, {
      token: directorToken,
      body: { status: S.rejected, rejectionReason: 'Chưa đủ căn cứ xác định tài sản hư hỏng.' },
    }),
    200,
    'DIRECTOR rejects disposal request with a reason',
  );
  assert.equal(rejectedDisposalResult.rejectionReason, 'Chưa đủ căn cứ xác định tài sản hư hỏng.');
  assert.equal(rejectedDisposalResult.rejectedBy, `${runId}_director`);
  assert.ok(rejectedDisposalResult.rejectedDate, 'disposal rejection records a timestamp');
  assert.equal(rejectedDisposalResult.approvedBy, undefined, 'rejection does not masquerade as approval');

  const disposal = expectStatus(
    await request('POST', '/api/inventory/disposals', {
      token: hcthToken,
      body: {
        equipmentId: equipment._id,
        equipmentName: 'Tên giả phải bị bỏ qua',
        department: 'Đơn vị giả phải bị bỏ qua',
        reason: 'Thanh lý sau kiểm kê E2E',
        inspectionFinding: 'HCTH đã đối chiếu thiết bị tại phòng',
      },
    }),
    201,
    'HCTH creates disposal request',
  );
  assert.equal(disposal.equipmentName, equipment.name, 'disposal uses the server-side equipment name');
  assert.equal(disposal.department, deptA, 'disposal uses the server-side equipment department');
  expectStatus(
    await request('POST', '/api/inventory/disposals', {
      token: hcthToken,
      body: { equipmentId: equipment._id, reason: 'Hồ sơ trùng' },
    }),
    409,
    'an asset cannot have two active disposal workflows',
  );
  expectStatus(
    await request('PUT', `/api/inventory/disposals/${disposal._id}`, {
      token: userToken,
      body: { status: S.directorApproved },
    }),
    403,
    'USER cannot update disposal request',
  );
  expectStatus(
    await request('PUT', `/api/inventory/disposals/${disposal._id}`, {
      token: directorToken,
      body: { status: S.directorApproved, decisionReference: 'QD-KK-E2E' },
    }),
    200,
    'DIRECTOR approves disposal request',
  );
  expectStatus(
    await request('PUT', `/api/inventory/disposals/${disposal._id}`, {
      token: directorToken,
      body: { status: S.disposed },
    }),
    403,
    'DIRECTOR cannot complete disposal after approval',
  );
  expectStatus(await request('PUT', `/api/inventory/disposals/${disposal._id}`, {
    token: hcthToken, body: { status: S.disposed },
  }), 400, 'approval alone does not remove the asset from inventory');
  expectStatus(await request('PUT', `/api/inventory/disposals/${disposal._id}`, {
    token: hcthToken, body: { status: S.disposed, execution: { method: 'Tiêu hủy', reference: 'BB-E2E',
      recipient: 'Tổ xử lý', performedOn: new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date()) } },
  }), 200, 'HCTH completes approved disposal request with a dated record');

  const equipmentAfterDisposal = await Equipment.findOne({ code: equipment.code }).lean();
  assert.equal(equipmentAfterDisposal.status, S.liquidated, 'disposal marks equipment as liquidated');
  assert.ok(equipmentAfterDisposal.history.some((event) => event.type === S.liquidated), 'equipment history includes disposal event');

  await checkInventoryCustody({ inventoryId: inventoryAudit._id, disposalId: disposal._id, hcthToken, directorToken, userToken, otherToken });
  const importedComputer = await checkCatalogImport(hcthToken);
  await checkImportedTag(importedComputer, hcthToken, userToken, otherToken);
  await checkRenumberedAsset(hcthToken, userToken, otherToken);
  await checkNewIssuingDepartment(hcthToken, userToken);
  await checkPendingCatalog(hcthToken, adminToken, [directorToken, deputyToken, managerToken, userToken]);
  await checkEquipmentSupplements(hcthToken, userToken, otherToken);

  expectStatus(await request('GET', '/api/auditlogs', { token: userToken }), 403, 'USER cannot read audit logs');
  const auditLogs = expectStatus(await request('GET', '/api/auditlogs', { token: adminToken }), 200, 'ADMIN reads audit logs');
  assert.ok(auditLogs.length > 0, 'audit logs are written during workflow');

  expectStatus(await request('GET', '/uploads/not-found.pdf'), 401, 'attachment reads require authentication');
  expectStatus(await request('GET', '/uploads/not-found.pdf', { token: userToken }), 404, 'authenticated attachment lookup does not expose missing files');
  expectStatus(await request('POST', '/api/upload'), 401, 'upload requires auth');
  expectStatus(await request('POST', '/api/upload', { token: adminToken }), 400, 'upload without file is rejected');

  const hcthAccount = await User.findOne({ username: `${runId}_hcth` }).lean();
  expectStatus(
    await request('PUT', `/api/users/${hcthAccount._id}`, {
      token: adminToken,
      body: { isActive: false },
    }),
    400,
    'ADMIN cannot lock the last active HCTH account',
  );

  const deputyAccount = await User.findOne({ username: `${runId}_deputy` }).lean();
  const directorAccount = await User.findOne({ username: `${runId}_director` }).lean();
  const accessReason = 'Quyết định phân quyền kiểm thử';
  const manageDirector = (id, body) => request('PUT', '/api/users/' + id, { token: adminToken, body: { ...body, accessReason } });
  for (const change of [{ isActive: false }, { role: 'USER' }, { role: 'DEPUTY_DIRECTOR', approvalDelegation: deputyAccount.approvalDelegation }]) {
    const denied = expectStatus(await manageDirector(directorAccount._id, change), 400, 'last director remains when a delegated deputy is available');
    assert.match(denied.message, /duyệt hợp đồng mua sắm/);
  }
  expectStatus(await request('DELETE', '/api/users/' + directorAccount._id, { token: adminToken, body: { accessReason } }), 400, 'last director cannot be deleted');
  // A pre-existing installation with no director can bootstrap one through the normal admin API.
  await User.updateOne({ _id: directorAccount._id }, { $set: { isActive: false } });
  const replacement = expectStatus(await request('POST', '/api/users', { token: adminToken, body: {
    username: runId + '_director_new', role: 'DIRECTOR', fullName: 'TGĐ thay thế', department: deptA, password, accessReason,
  } }), 201, 'admin can create the first active director');
  expectStatus(await manageDirector(directorAccount._id, { isActive: true }), 200, 'admin can restore a director');
  const raced = await Promise.all([replacement._id, directorAccount._id].map(id => manageDirector(id, { isActive: false })));
  assert.deepEqual(raced.map(response => response.status).sort(), [200, 400], 'concurrent deactivation retains one active director');
  expectStatus(await manageDirector(directorAccount._id, { isActive: true }), 200, 'reactivate original director for remaining tests');
  expectStatus(await request('DELETE', '/api/users/' + replacement._id, { token: adminToken, body: { accessReason } }), 200, 'remove replacement after restoring original director');
  expectStatus(
    await request('PUT', `/api/users/${deputyAccount._id}`, {
      token: adminToken,
      body: { approvalDelegation: { isActive: false, scopes: [] }, accessReason },
    }),
    200,
    'ADMIN can disable deputy procurement delegation while an active director remains',
  );
  expectStatus(
    await request('PUT', `/api/users/${directorAccount._id}`, {
      token: adminToken,
      body: { isActive: false },
    }),
    400,
    'ADMIN cannot lock the last active procurement approver',
  );

  await assertLastAdminRace('demote', ({ adminA, adminB, tokenA, tokenB }) => [
    request('PUT', `/api/users/${adminB._id}`, { token: tokenA, body: { role: 'USER', accessReason } }),
    request('PUT', `/api/users/${adminA._id}`, { token: tokenB, body: { role: 'USER', accessReason } }),
  ]);
  await assertLastAdminRace('lock', ({ adminA, adminB, tokenA, tokenB }) => [
    request('PUT', `/api/users/${adminB._id}`, { token: tokenA, body: { isActive: false, accessReason } }),
    request('PUT', `/api/users/${adminA._id}`, { token: tokenB, body: { isActive: false, accessReason } }),
  ]);
  await assertLastAdminRace('delete', ({ adminA, adminB, tokenA, tokenB }) => [
    request('DELETE', `/api/users/${adminB._id}`, { token: tokenA, body: { accessReason } }),
    request('DELETE', `/api/users/${adminA._id}`, { token: tokenB, body: { accessReason } }),
  ]);
}

async function checkEquipmentSupplements(reviewer, staff, otherDepartment) {
  const base = '/api/equipment-supplements';
  const post = (suffix, token, body) => request('POST', base + suffix, { token, body });
  const user = expectStatus(await request('GET', '/api/auth/me', { token: staff }), 200, 'read reporter identity');
  const name = user.isNamedAccount ? user.fullName : 'Nhân viên đi ghi nhận';
  const facts = { reporterName: name, source: 'Quan sát trực tiếp', observedOn: '2025-09-11' };
  const asset = await Equipment.create({ name: 'Máy tính kiểm thử bổ sung', code: runId + '-supplement', department: deptA,
    assetProfile: { typeCode: 'MT', revision: 0 } });
  const id = String(asset._id);
  const upload = new FormData();
  upload.append('file', new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l3kAAAAASUVORK5CYII=', 'base64')],
    { type: 'image/png' }), 'nhan-may.png');
  const file = await fetch(baseUrl + '/api/upload', { method: 'POST', headers: { Authorization: 'Bearer ' + staff }, body: upload });
  assert.equal(file.status, 200);
  const { url } = await file.json();
  const readPhoto = async (token) => (await fetch(baseUrl + url, { headers: { Authorization: 'Bearer ' + token } })).status;
  const body = { ...facts, requestId: randomUUID(), equipmentId: id, values: { ram: '16 GB', serial: 'QA-SERIAL' }, photos: [url] };
  expectStatus(await post('', staff, { ...body, values: { price: '1000' } }), 400, 'staff cannot propose an accounting change');
  const wrongDepartment = await post('', otherDepartment, { ...body, requestId: randomUUID(), photos: [] });
  assert.ok([403, 404].includes(wrongDepartment.status));
  const proposal = expectStatus(await post('', staff, body), 201, 'collect details and a real photo outside inventory');
  const path = '/' + proposal._id;
  const retry = await post('', staff, body);
  assert.ok([200, 201].includes(retry.status));
  assert.equal(retry.data._id, proposal._id);
  const mine = expectStatus(await request('GET', base, { token: staff }), 200, 'view supplements for own department');
  assert.equal(mine.filter(row => row._id === proposal._id).length, 1);
  const others = expectStatus(await request('GET', base, { token: otherDepartment }), 200, 'other department lists only its own supplements');
  assert.ok(!others.some(row => row._id === proposal._id));
  assert.equal((await Equipment.findById(id).lean()).assetProfile.values?.ram, undefined);
  assert.equal(await readPhoto(reviewer), 200);
  assert.equal(await readPhoto(otherDepartment), 404);
  const decision = { expectedRevision: proposal.revision, expectedProfileRevision: 0, action: 'accept',
    acceptedFields: ['ram'], acceptedPhotos: [url], note: 'Đã đối chiếu RAM và ảnh. Cần đọc lại serial.' };
  expectStatus(await post(path + '/review', staff, decision), 403, 'reporter cannot approve their own account as HCTH');
  expectStatus(await post(path + '/review', reviewer, { ...decision, expectedProfileRevision: 7 }), 409, 'prevent approval against an outdated profile');
  expectStatus(await post(path + '/review', reviewer, decision), 200, 'HCTH applies selected values and photo');
  const approved = await Equipment.findById(id).lean();
  assert.equal(approved.assetProfile.values.ram, '16 GB');
  assert.ok(!approved.assetProfile.values.serial);
  assert.deepEqual(approved.assetProfile.photos, [url]);
  assert.equal(approved.department, deptA);
  assert.equal(approved.code, asset.code);
  assert.equal(approved.assetProfile.revision, 1);
  assert.equal(await readPhoto(staff), 200);
  const duplicate = await post(path + '/review', reviewer, decision);
  assert.ok([200, 409].includes(duplicate.status));
  assert.equal((await Equipment.findById(id).lean()).assetProfile.revision, 1);

  const unidentified = expectStatus(await post('', staff, { ...facts, requestId: randomUUID(), equipmentName: 'Một ghế gãy',
    values: { observedLocation: 'Hội trường', conditionNote: 'Gãy chân sau' }, photos: [] }), 201, 'record an unidentified chair');
  assert.ok(!unidentified.equipmentId);
  const clarify = expectStatus(await post('/' + unidentified._id + '/review', reviewer, {
    expectedRevision: unidentified.revision, action: 'clarify', note: 'Cho biết vị trí hàng ghế.' }), 200, 'HCTH requests clarification');
  const assessment = { observedLocation: 'Hàng cuối hội trường', conditionNote: 'Gãy chân sau',
    operatingCondition: 'Không sử dụng được', qualityGrade: 'Mất phẩm chất',
    departmentRecommendation: 'Đề nghị thanh lý', recommendationNote: 'Chân ghế gãy tại hai mối hàn.' };
  expectStatus(await post('/' + unidentified._id + '/resubmit', staff, {
    ...facts, expectedRevision: clarify.revision, values: { ...assessment, qualityGrade: 'đã thanh lý' }, photos: [],
  }), 400, 'validate department assessment before sending it to HCTH');
  const clarified = expectStatus(await post('/' + unidentified._id + '/resubmit', staff, {
    ...facts, expectedRevision: clarify.revision, values: assessment, photos: [] }),
  200, 'department supplies evidence without guessing a device code');
  assert.equal(clarified.status, 'PENDING');
  assert.ok(!clarified.equipmentId);
  const chair = await Equipment.create({ name: 'Ghế đã cho mượn', department: deptB, code: runId + '-borrowed-chair',
    assetProfile: { typeCode: 'NT', revision: 0 } });
  const match = { expectedRevision: clarified.revision, expectedProfileRevision: 0, action: 'accept',
    acceptedFields: Object.keys(assessment) };
  expectStatus(await post('/' + clarified._id + '/review', reviewer, match), 400, 'unidentified observation must be linked explicitly');
  const before = await Equipment.countDocuments();
  expectStatus(await post('/' + clarified._id + '/review', reviewer, { ...match, equipmentId: String(chair._id), expectedDepartment: deptA }),
    409, 'reject a match when current custody changed since the reviewer opened the target');
  const linked = expectStatus(await post('/' + clarified._id + '/review', reviewer, { ...match, equipmentId: String(chair._id), expectedDepartment: deptB }),
    200, 'HCTH links borrowed equipment to its existing record');
  assert.equal(String(linked.resolvedEquipmentId), String(chair._id));
  assert.deepEqual(linked.history.map(entry => entry.status), ['PENDING', 'NEEDS_INFO', 'PENDING']);
  assert.equal(linked.history[0].values.observedLocation, 'Hội trường');
  assert.equal(linked.history[1].reviewNote, 'Cho biết vị trí hàng ghế.');
  const updatedChair = await Equipment.findById(chair._id).lean();
  assert.equal(updatedChair.department, deptB);
  assert.equal(updatedChair.assetProfile.values.observedLocation, 'Hàng cuối hội trường');
  for (const [key, value] of Object.entries(assessment)) assert.equal(updatedChair.assetProfile.values[key], value);
  assert.equal(updatedChair.status, chair.status, 'a proposal to retire equipment leaves its lifecycle status alone');
  assert.equal(updatedChair.condition, chair.condition);
  assert.equal(updatedChair.assetProfile.changes.at(-1).reportedDepartment, deptA);
  assert.equal(updatedChair.assetProfile.changes.at(-1).equipmentDepartment, deptB);
  const profileUrl = '/api/equipments/' + encodeURIComponent(chair.code) + '/profile';
  const hcthPhotoUpload = await fetch(baseUrl + '/api/upload', { method: 'POST', headers: { Authorization: 'Bearer ' + reviewer }, body: upload });
  assert.equal(hcthPhotoUpload.status, 200);
  const { url: chairPhoto } = await hcthPhotoUpload.json();
  const correction = { expectedRevision: updatedChair.assetProfile.revision, typeCode: 'NT', assessment: 'VERIFIED',
    observedOn: '2025-09-12', source: 'Kiểm tra lại cùng kỹ thuật', photos: [chairPhoto], values: {
      qualityGrade: 'Kém phẩm chất', departmentRecommendation: 'Sửa chữa', recommendationNote: 'Có thể hàn lại khung.' } };
  expectStatus(await request('PUT', profileUrl, { token: staff, body: correction }), 403, 'only HCTH edits the verified record');
  expectStatus(await request('PUT', profileUrl, { token: reviewer, body: { ...correction, values: { operatingCondition: 'invalid' } } }),
    400, 'direct HCTH edits validate the same operating conditions');
  const corrected = expectStatus(await request('PUT', profileUrl, { token: reviewer, body: correction }), 200, 'record follow-up assessment');
  assert.equal(corrected.assetProfile.values.qualityGrade, 'Kém phẩm chất');
  assert.equal(corrected.assetProfile.changes.at(-1).fields.find(row => row.key === 'departmentRecommendation').before, 'Đề nghị thanh lý');
  assert.equal(corrected.status, chair.status);
  const qualityList = expectStatus(await request('GET', '/api/equipments', { token: reviewer }), 200, 'read catalogue with confirmed quality');
  const qualityRow = qualityList.find(equipment => equipment._id === String(chair._id));
  assert.equal(qualityRow.verifiedCondition.qualityGrade, 'Kém phẩm chất');
  assert.equal(qualityRow.assetProfile.changes, undefined, 'the register does not expose raw assessment history');
  const qualityDetail = expectStatus(await request('GET', '/api/equipments/' + encodeURIComponent(chair.code),
    { token: reviewer }), 200, 'read equipment quality');
  assert.deepEqual(qualityDetail.verifiedCondition, qualityRow.verifiedCondition);
  expectStatus(await request('PUT', profileUrl, { token: reviewer, body: correction }), 409, 'a stale correction cannot replace a newer assessment');
  assert.ok(!updatedChair.assetProfile.values.tagLocation);
  assert.equal(updatedChair.assetProfile.changes.at(-1).reportedByName, name);
  assert.equal(await Equipment.countDocuments(), before);

  const issue = 'Máy ngừng chạy sau năm phút.';
  const repairProposal = expectStatus(await post('', staff, { ...body, requestId: randomUUID(),
    values: { conditionNote: issue, departmentRecommendation: 'Sửa chữa' } }), 201, 'submit follow-up repair recommendation');
  const followPath = '/api/repairs/recommendations/' + id;
  const follow = async token => expectStatus(await request('GET', followPath, { token }), 200, 'read equipment repair follow-up');
  assert.equal((await follow(reviewer)).proposal, null, 'an unapproved submission is not eligible');
  expectStatus(await post('/' + repairProposal._id + '/review', reviewer, { expectedRevision: 0, expectedProfileRevision: 1,
    action: 'accept', acceptedFields: ['conditionNote', 'departmentRecommendation'], acceptedPhotos: [url] }),
    200, 'verify fault and photo before proposing repair');
  const { proposal: verified } = await follow(reviewer);
  assert.equal(verified.id, repairProposal._id);
  assert.equal(verified.issue, issue);
  assert.deepEqual(verified.photos, [url]);
  assert.equal((await follow(staff)).proposal, null);
  const repairBody = { equipmentId: id, issue: verified.issue, requesterName: name, recommendation: {
    id: verified.id, expectedProfileRevision: verified.expectedProfileRevision } };
  const submitRepair = (token, payload = repairBody) => request('POST', '/api/repairs', { token, body: payload });
  expectStatus(await submitRepair(staff), 403, 'only HCTH can convert the recommendation into a repair');
  expectStatus(await submitRepair(reviewer, { ...repairBody, recommendation: { ...repairBody.recommendation, expectedProfileRevision: 0 } }),
    409, 'prevent creating a ticket from a stale review');
  const concurrent = await Promise.all([submitRepair(reviewer), submitRepair(reviewer)]);
  assert.deepEqual(concurrent.map(x => x.status).sort(), [200, 201]);
  assert.equal(concurrent[0].data._id, concurrent[1].data._id);
  assert.deepEqual(concurrent[0].data.sourceAssessment.photos, [url]);
  const ticketId = concurrent[0].data._id;
  expectStatus(await submitRepair(reviewer, { ...repairBody, issue: 'Khác' }), 409, 'conflicting replay leaves the first report intact');
  expectStatus(await request('PUT', '/api/repairs/' + ticketId, { token: reviewer, body: { status: 'Đã tiếp nhận',
    hcthAssessment: 'Đúng thực tế', hcthProposal: 'Kiểm tra nguồn', assignedTo: 'Tổ điện' } }), 200, 'assign the linked repair');
  const related = (await follow(staff)).tickets;
  assert.equal(related.length, 1);
  assert.equal(related[0].assignedTo, 'Tổ điện');
  assert.equal(related[0].status, 'Đã tiếp nhận');
  assert.equal(await readPhoto(otherDepartment), 404, 'repair evidence remains scoped to the owning department');

  const directPath = '/api/repairs/recommendations/' + chair._id;
  const direct = async () => expectStatus(await request('GET', directPath, { token: reviewer }), 200, 'read direct HCTH recommendation');
  const directDraft = (await direct()).proposal;
  assert.deepEqual(directDraft.photos, [chairPhoto]);
  assert.equal(directDraft.issue, correction.values.recommendationNote, 'exclude fault text from an older, different proposal');
  expectStatus(await request('PUT', profileUrl, { token: reviewer, body: { ...correction, expectedRevision: directDraft.expectedProfileRevision,
    observedOn: '2025-09-10', values: { conditionNote: 'Ghi chú cũ.' }, photos: [] } }), 200, 'append an earlier observation');
  const latestDirect = (await direct()).proposal;
  assert.equal(latestDirect.id, directDraft.id);
  const directBody = { equipmentId: String(chair._id), issue: latestDirect.issue, requesterName: 'Tổ kỹ thuật',
    recommendation: { id: latestDirect.id, expectedProfileRevision: latestDirect.expectedProfileRevision } };
  const directTicket = expectStatus(await submitRepair(reviewer, directBody), 201, 'create directly verified repair');
  expectStatus(await request('DELETE', '/api/repairs/' + directTicket._id, { token: reviewer }), 200, 'archive pending repair');
  assert.ok((await direct()).tickets[0].archivedAt, 'archival retains proposal history');
  const linkedAgain = expectStatus(await submitRepair(reviewer, directBody), 200, 'archival does not allow duplicate issuance');
  assert.equal(linkedAgain._id, directTicket._id);
}

async function checkNewIssuingDepartment(token, unitToken) {
  const path = '/api/equipments/departments/codes';
  const department = 'Bến Thủy - Phòng Quản lý hạ tầng';
  const anotherDepartment = 'Bến Thủy - Phòng Chuyển đổi số';
  await Equipment.insertMany([department, anotherDepartment].map((owner, index) => ({
    name: 'Ghế từ hồ sơ điều chuyển', department: owner, code: `${runId}-old-tag-${index}`,
  })));
  const lookup = () => request('GET', path, { token });
  const register = (body, actor = token) => request('POST', path, { token: actor, body });
  const first = { department, unit: 'Bến Thủy', abbreviation: 'QLHT' };
  const rows = expectStatus(await lookup(), 200, 'list issuing departments');
  assert.ok(rows.some(row => row.department === department && !row.prefix));
  const room = 'A7 - Khu thử X';
  const combinedRoom = 'A7 - Khu thử X + Y';
  const issuers = mongoose.connection.db.collection('equipmentdepartments');
  await issuers.insertMany([[room, 'X'], [combinedRoom, 'XY']].map(([label, abbreviation]) => ({
    _id: label.toLocaleLowerCase('vi'), department: label, prefix: 'CNT-TB-A7-' + abbreviation,
  })));
  const options = expectStatus(await lookup(), 200, 'list the runtime A7 issuers');
  assert.ok(options.some(row => row.department === combinedRoom && row.prefix === 'CNT-TB-A7-XY'));
  const inventoryUnits = expectStatus(await request('GET', '/api/inventory/departments', { token }), 200,
    'empty registered A7 rooms are available to inventory');
  assert.ok(inventoryUnits.includes(room) && inventoryUnits.includes(combinedRoom));
  const issue = owner => request('POST', '/api/equipments', { token, body: { name: 'Ghế A7', department: owner } });
  const single = expectStatus(await issue(room), 201, 'issue an A7 room label');
  const combined = expectStatus(await issue(combinedRoom), 201, 'issue a distinct label for the combined room');
  assert.equal(single.code, 'CNT-TB-A7-X-001');
  assert.equal(combined.code, 'CNT-TB-A7-XY-001');
  const report = expectStatus(await request('POST', '/api/inventory/audits', { token, body: {
    title: 'Kiểm kê phòng thử', period: 'Kiểm A7', department: room,
  } }), 201, 'snapshot only the selected A7 room');
  assert.deepEqual(report.items.map(item => item.equipmentCode), [single.code]);
  expectStatus(await request('GET', '/api/equipments/' + single.code, { token: unitToken }), 403,
    'another department cannot read equipment by its A7 tag');
  expectStatus(await register(first, unitToken), 403, 'only HCTH registers an issuing department');
  expectStatus(await register({ ...first, unit: 'Cửa Lò' }), 400, 'reject a mismatched unit');
  expectStatus(await register({ ...first, abbreviation: 'KTH' }), 409, 'protect built-in department codes');
  expectStatus(await request('POST', '/api/equipments', { token, body: { name: 'Máy in', department } }),
    400, 'never invent a shared prefix for an unregistered department');
  const claims = await Promise.all([register(first), register({ ...first, department: anotherDepartment })]);
  assert.deepEqual(claims.map(result => result.status).sort(), [201, 409]);
  const winner = claims[0].status === 201 ? department : anotherDepartment;
  expectStatus(await register({ ...first, department: winner, abbreviation: 'KHAC' }), 409, 'keep the department prefix immutable');
  const result = expectStatus(await request('POST', '/api/equipments', {
    token, body: { name: 'Máy in', department: winner.toLocaleUpperCase('vi') },
  }), 201, 'issue a code for a newly registered department');
  assert.equal(result.code, 'CNT-TB-BT-QLHT-001');
  assert.equal(result.department, winner);
  assert.equal((await lookup()).data.find(row => row.department === winner).prefix, 'CNT-TB-BT-QLHT');
}

async function checkPendingCatalog(hcthToken, adminToken, restrictedTokens) {
  const path = '/api/equipments/catalog/pending-2025';
  const read = token => request('GET', path, { token });
  expectStatus(await read(), 401, 'pending catalog requires sign-in');
  for (const token of restrictedTokens) expectStatus(await read(token), 403, 'pending catalog is limited to HCTH and ADMIN');
  assert.deepEqual(expectStatus(await read(adminToken), 200, 'no replacement yet'), { totalQuantity: 0, rows: [] });
  const rooms = expectStatus(await request('GET', '/api/users/departments', { token: adminToken }), 200, 'account form reads registered rooms');
  assert.ok(rooms.includes('A7 - Khu thử X'));
  expectStatus(await request('GET', '/api/users/departments', { token: restrictedTokens[0] }), 403, 'account options require ADMIN');

  const group = { sourceRef: 'VP!10', sheet: 'VP', name: 'Thiết bị thử', sourceDepartment: 'Phòng thử', reason: 'Chờ xác nhận nơi giữ' };
  const receipts = mongoose.connection.db.collection('release_migrations');
  const item = ordinal => ({ ...group, ordinal, sourceKey: 'fixture-' + ordinal, proposedCode: null, historical: { privateNote: 'private' } });
  const first = { _id: 'fresh-catalog-2025-' + 'a'.repeat(64), kind: 'catalog-replacement', period: 2025, at: new Date(0), pending: [item(1)] };
  const latest = { ...first, _id: 'fresh-catalog-2025-' + 'b'.repeat(64), at: new Date(1), rows: ['private'], pending: [
    item(1), item(2), { ...item(3), sourceRef: 'VP!11' }, { ...item(4), proposedCode: 'CNT-TB-TEST-X-001' },
  ] };
  await receipts.insertMany([first, latest, { ...latest, _id: 'another-period', at: new Date(2), period: 2024 }]);
  for (const token of [adminToken, hcthToken]) {
    const actual = expectStatus(await read(token), 200, 'latest authorized snapshot only includes grouped public fields');
    assert.deepEqual(actual, { totalQuantity: 3, rows: [{ ...group, quantity: 2 }, { ...group, sourceRef: 'VP!11', quantity: 1 }] });
  }
  await receipts.insertOne({ ...first, _id: 'fresh-catalog-2025-' + 'c'.repeat(64), at: new Date(3), pending: [] });
  assert.deepEqual(expectStatus(await read(hcthToken), 200, 'a later empty list supersedes earlier pending entries'), { totalQuantity: 0, rows: [] });
}

async function checkCatalogImport(token) {
  const post = body => request('POST', '/api/equipments/bulk', { token, body });
  const source = `${runId}-MT.25-007`;
  const chair = { name: `${runId} catalog chair`, department: deptA };
  const imported = {
    importId: 'a'.repeat(64),
    items: [{ ...chair, code: source, department: deptA.toUpperCase() }, { ...chair, department: deptB }, chair],
  };
  expectStatus(await post(imported), 201, 'import rows with and without source identifiers');
  const rows = await Equipment.find({ name: chair.name }).lean();
  const first = rows.find(row => row.importedCode === source);
  assert.equal(first.department, deptA);
  assert.equal(first.assetProfile.typeCode, 'MT');
  const next = rows.find(row => !row.importedCode && row.department === deptA);
  const other = rows.find(row => row.department === deptB);
  const parts = code => code.split('-').slice(0, -1).join('-');
  assert.ok(first.code.startsWith('CNT-TB-'));
  assert.equal(parts(first.code), parts(next.code));
  assert.notEqual(parts(first.code), parts(other.code));
  assert.equal(Number(next.code.split('-').at(-1)), Number(first.code.split('-').at(-1)) + 1);
  expectStatus(await post(imported), 409, 'retry does not duplicate imported assets');
  expectStatus(await post([{ ...chair, code: source.toUpperCase(), department: deptB }]), 409, 'same source in another file and department');
  expectStatus(await post([{ ...chair, code: first.code }]), 409, 'reimport exported catalog code');
  expectStatus(await post([{ ...chair, code: 'CNT-TB-CL-XYZ-999999' }]), 400, 'reserve unissued department code');
  assert.equal(await Equipment.countDocuments({ name: chair.name }), 3);
  const anonymous = { items: [chair, chair], importId: 'b'.repeat(64) };
  const concurrent = await Promise.all([post(anonymous), post(anonymous)]);
  assert.deepEqual(concurrent.map(response => response.status).sort(), [201, 409]);
  expectStatus(await post({ ...anonymous, importId: 'c'.repeat(64) }), 201, 'an independent later delivery may contain identical assets');
  assert.equal(await Equipment.countDocuments({ name: chair.name }), 7);
  return first;
}

async function checkRenumberedAsset(token, userToken, otherToken) {
  const old = `E2E-${runId}-MT.24-002`;
  const code = 'CNT-TB-VPC-HCTH-80000';
  const eq = await Equipment.create({ code: old, department: deptA, name: 'Thiết bị đang kiểm kê' });
  const makeReport = (key, period) => request('POST', '/api/inventory/audits', { token, body: {
    title: 'Kiểm tra đổi mã', period, department: deptA, items: [{ equipmentCode: key, equipmentName: eq.name, department: deptA, actualStatus: S.good }],
  } });
  const report = expectStatus(await makeReport(old, 'Đang mở trước khi cấp mã'), 201, 'open a report before changing the equipment number');
  // Simulate the migration's atomic in-place identity update on the disposable E2E database.
  await Equipment.collection.updateOne({ _id: eq._id }, { $set: { code, legacyCode: old } });
  const lookup = '/api/equipments/' + encodeURIComponent(old);
  const item = expectStatus(await request('GET', lookup, { token: userToken }), 200, 'old QR opens its original equipment');
  assert.equal(item._id, String(eq._id));
  assert.equal(item.code, code);
  expectStatus(await request('GET', lookup, { token: otherToken }), 403, 'old QR respects department permission after renumbering');
  const fresh = expectStatus(await makeReport(code, 'Kỳ kiểm sau cấp mã'), 201, 'new inventory snapshots the new primary and old tag');
  assert.equal(fresh.items[0].legacyCode, old);
  assert.equal(fresh.items[0].countPolicy, 'individual');
  const previous = expectStatus(await request('GET', '/api/inventory/audits/' + report._id, { token }), 200, 'reload prior report');
  assert.equal(previous.items[0].equipmentCode, old);
  assert.equal(previous.items[0].currentCode, code);
  const retry = expectStatus(await makeReport(code, 'Đang mở trước khi cấp mã'), 200, 'retry old selection using the new code');
  assert.equal(retry._id, report._id);
  for (const [entry, tag] of [[report, code], [fresh, old]]) {
    const updated = expectStatus(await request('PUT', '/api/inventory/audits/' + entry._id + '/items/' + encodeURIComponent(tag) + '/field-result',
      { token, body: { expectedRevision: 0, method: 'tag', tag, location: deptA } }), 200, 'verify old and current QR across an open report');
    if (entry === report) assert.equal(updated.items[0].currentCode, code, 'follow-up field counts retain the scan alias');
  }
  expectStatus(await request('POST', '/api/equipments/bulk', { token, body: [{ name: 'Duplicate', department: deptB, code: old }] }),
    409, 'an old QR cannot be imported as a new physical device');
}

async function checkImportedTag(asset, token, userToken, otherToken) {
  const tag = asset.importedCode.toUpperCase();
  const aliasUrl = '/api/equipments/' + encodeURIComponent(tag);
  const visible = expectStatus(await request('GET', aliasUrl, { token: userToken }), 200, 'read record from source label');
  assert.equal(visible.code, asset.code);
  expectStatus(await request('GET', aliasUrl, { token: otherToken }), 403, 'source label enforces department scope');
  const report = expectStatus(await request('POST', '/api/inventory/audits', { token, body: {
    title: 'Đối chiếu tem cũ', period: 'Kiểm tem nguồn', department: deptA,
    items: [{ equipmentCode: asset.code, equipmentName: asset.name, department: deptA, actualStatus: S.good }],
  } }), 201, 'create report including imported computer');
  assert.equal(report.items[0].importedCode, asset.importedCode);
  const url = '/api/inventory/audits/' + report._id;
  const observe = (suffix, body, method = 'POST') => request(method, url + suffix, { token, body });
  expectStatus(await observe('/extras', { expectedRevision: 0, equipmentName: asset.name, equipmentCode: tag }), 409,
    'source label cannot be entered as an unidentified extra');
  const counted = expectStatus(await observe('/items/' + encodeURIComponent(asset.code) + '/field-result', {
    expectedRevision: 0, method: 'tag', tag, location: deptA,
  }, 'PUT'), 200, 'old label counts the correct individually tracked equipment');
  assert.equal(counted.items[0].identityEvidence, tag);
  const found = expectStatus(await observe('/field-observations', { expectedRevision: 1, tag, location: deptA,
    equipmentName: asset.name, evidence: 'Nhãn kiểm kê từ sổ cũ' }), 200, 'record source label in field');
  expectStatus(await observe('/field-observations', { expectedRevision: 2, tag: asset.code, location: deptA,
    equipmentName: asset.name, evidence: 'Tem hiện hành' }), 409, 'both tags identify the same pending observation');
  const resolve = '/field-observations/' + found.fieldObservations[0]._id + '/resolve';
  expectStatus(await observe(resolve, { outcome: 'extra', reason: 'Thử phân loại', expectedRevision: 2 }), 409,
    'field observations cannot classify an imported label as extra');
  const matched = expectStatus(await observe(resolve, { expectedRevision: 2, reason: 'Đã khớp tem cũ', outcome: 'matched',
    reportId: report._id, targetRevision: 2, equipmentCode: asset.code }), 200, 'source label is valid without a tag correction');
  assert.equal(matched.fieldObservations[0].targetCode, asset.code);
  assert.equal(matched.fieldObservations[0].tagCorrection, undefined);
}

let failed = false;
let ownsTestDatabase = false;
try {
  await prepareDisposableDatabase();
  ownsTestDatabase = true;
  server = await startServer({ host: '127.0.0.1' });
  await run();
  await checkDepartmentEquipmentAllocation();
} catch (error) {
  console.error('E2E FAIL:', error);
  failed = true;
} finally {
  if (server) await new Promise((resolve) => server.close(resolve));
  const { stopAuditReliability } = await import('./helpers/auditReliability.js');
  try {
    await stopAuditReliability({ replay: false });
    await mongoose.disconnect();
    if (ownsTestDatabase) {
      const client = new mongoose.mongo.MongoClient(testMongoUri);
      try {
        await client.connect();
        assert.equal(client.db().databaseName, dbName);
        await client.db().dropDatabase();
      } finally {
        await client.close();
      }
    }
    // Only an empty spool is a successful cleanup.
    await rmdir(testSpool);
  } catch (error) {
    console.error('E2E cleanup failed:', error.message);
    failed = true;
  }
}

// Set the final status only after cleanup, so a failed assertion cannot be
// accidentally reported as success by later cleanup work.
if (failed) process.exit(1);
console.log(`E2E PASS: ${dbName}`);
