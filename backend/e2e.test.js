import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import bcrypt from 'bcrypt';
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import { buildIsolatedE2eMongoTarget } from './helpers/databaseSafety.js';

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
  assert.ok(audit.items.every((item) => item.department === department
    && item.presence === 'unchecked' && !item.checkedAt && item.bookStatus === S.good && item.bookCondition === 92));
  assert.deepEqual(audit.items.map(i => i.equipmentCode).sort(), fixtures.map(i => i.code).sort());
  const url = `${audits}/${audit._id}`;
  const patch = (code, body, token = hcthToken) => request('PATCH', `${url}/items/${encodeURIComponent(code)}`, { token, body });
  const close = (expectedRevision, token = hcthToken) => request('PUT', url, {
    token, body: { expectedRevision, status: S.completed },
  });
  expectStatus(await close(0), 409, 'unfinished count cannot be posted to the ledger');
  assert.equal(await Equipment.countDocuments({ department, 'history.sourceId': `inventory:${audit._id}` }), 0);
  const found = { presence: 'found', actualStatus: S.poor, condition: 64, recommendation: 'Sửa chữa' };
  expectStatus(await patch(fixtures[0].code, { expectedRevision: 0, ...found }, userToken), 403,
    'regular account cannot edit the count');
  expectStatus(await patch(fixtures[0].code, { expectedRevision: 0, presence: 'missing' }), 400,
    'missing equipment requires an explanation');
  let revision = audit.revision;
  const [missing, reserved, transferred] = fixtures;
  const checkedAtStart = Date.now();
  for (const row of fixtures) {
    const value = row === missing ? { presence: 'missing', note: 'Đã kiểm tra tại kho, chưa tìm thấy' } : found;
    const updated = expectStatus(await patch(row.code, { ...value, expectedRevision: revision }), 200, 'record physical verification');
    const item = updated.items.find((entry) => entry.equipmentCode === row.code);
    assert.equal(item.presence, value.presence);
    assert.equal(item.checkedBy, `${runId}_hcth`);
    assert.ok(Number.isFinite(Date.parse(item.checkedAt)));
    assert.equal(updated.revision, ++revision);
  }
  const extra = { equipmentName: 'Màn hình chưa có trên sổ', equipmentCode: `EXTRA-${runId}`, note: 'Tem tại phòng thực hành' };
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
  assert.ok(closed.items.find((entry) => entry.equipmentCode === reserved.code)?.reconciliationNote);
  assert.ok(closed.items.find((entry) => entry.equipmentCode === transferred.code)?.reconciliationNote);
  assert.equal(closed.extras[0].equipmentCode, extra.equipmentCode);
  const closedMs = Date.now() - closeStart;
  expectStatus(await close(revision), 400, 'cannot apply the same count twice');
  assert.equal(await Equipment.countDocuments({ department, 'history.sourceId': `inventory:${audit._id}`, condition: 64, status: S.poor }), size - 3);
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
  expectStatus(
    await request('PUT', `/api/users/${managedUser._id}`, {
      token: adminToken,
      body: { fullName: 'E2E Managed Account Updated', role: 'USER', department: deptB, isActive: true },
    }),
    200,
    'ADMIN updates managed account',
  );
  expectStatus(
    await request('PUT', `/api/users/${managedUser._id}/password`, {
      token: adminToken,
      body: { password: 'Reset!Pass2026' },
    }),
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
  expectStatus(
    await request('PUT', `/api/users/${managedUser._id}`, {
      token: adminToken,
      body: { fullName: 'E2E Managed Account Updated', role: 'USER', department: deptB, isActive: false },
    }),
    200,
    'ADMIN locks managed account',
  );
  await loginWithPassword(`${runId}_managed`, 'Reset!Pass2026', 401);
  expectStatus(
    await request('DELETE', `/api/users/${managedUser._id}`, { token: adminToken }),
    200,
    'ADMIN deletes managed account',
  );

  expectStatus(await request('GET', '/api/equipments'), 401, 'equipment list requires auth');
  expectStatus(
    await request('POST', '/api/equipments', {
      token: userToken,
      body: { name: 'Không được tạo', department: deptA },
    }),
    403,
    'USER cannot create equipment',
  );

  const equipment = expectStatus(
    await request('POST', '/api/equipments', {
      token: hcthToken,
      body: {
        name: `Máy tính E2E ${runId}`,
        specs: 'Core i5, 16GB RAM',
        department: deptA,
        purchaseYear: 2026,
        price: 12000000,
        typeCode: 'MT',
      },
    }),
    201,
    'HCTH creates equipment',
  );
  assert.ok(equipment.code, 'created equipment has generated code');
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
      await request('DELETE', `/api/repairs/${departmentRaceRepair.body._id}?reason=${encodeURIComponent('Kết thúc kiểm thử chuyển đơn vị')}`, {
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
  expectStatus(
    await request('PUT', `/api/repairs/${repair._id}`, {
      token: hcthToken,
      body: {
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
      },
    }),
    200,
    'HCTH completes repair',
  );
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
    'low-cost procurement requires at least 3 quotations',
  );

  const plannedProcurement = expectStatus(
    await request('PUT', `/api/procurements/${lowCostProcurement._id}`, {
      token: hcthToken,
      body: {
        status: S.planned,
        hcthOpinion: 'Đủ điều kiện tổng hợp kế hoạch',
        quotations: quotations(),
        selectedSupplier: 'Nhà cung cấp A',
      },
    }),
    200,
    'HCTH reviews low-cost procurement with 3 quotations',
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
  for (const partial of [{}, { contractNumber: 'HĐ-E2E-01' }, { contractAttachment: '/uploads/contract-e2e.pdf' }]) {
    expectStatus(await request('PUT', `/api/procurements/${highCostProcurement._id}`, {
      token: hcthToken,
      body: { status: S.planned, quotations: quotations(), selectedSupplier: 'Nhà cung cấp A', ...partial },
    }), 400, 'at exactly 20M, neither quotations nor a partial contract suffice');
  }
  const contractReview = expectStatus(
    await request('PUT', `/api/procurements/${highCostProcurement._id}`, {
      token: hcthToken,
      body: {
        status: S.planned,
        selectedSupplier: 'Nhà cung cấp A',
        contractNumber: 'HĐ-E2E-01',
        contractAttachment: '/uploads/contract-e2e.pdf',
      },
    }),
    200,
    'high-cost procurement accepts a contract at the threshold branch',
  );
  assert.equal(contractReview.requiresContract, true);
  // Model an older already-reviewed request, whose first review predates the contract rule.
  await ProcurementRequest.updateOne({ _id: highCostProcurement._id }, { $unset: { contractNumber: 1 } });
  expectStatus(await request('PUT', `/api/procurements/${highCostProcurement._id}`, {
    token: directorToken, body: { status: S.directorApproved },
  }), 400, 'direct approval rechecks a stored 20M contract');
  const supplement = (data, token = hcthToken) => request('PUT', `/api/procurements/${highCostProcurement._id}`, {
    token, body: { status: S.planned, ...data },
  });
  expectStatus(await supplement({ contractNumber: 'HĐ-E2E-01' }, userToken), 403, 'only HCTH supplements the contract');
  expectStatus(await supplement({ contractNumber: 'HĐ-E2E-01', contractAttachment: '/uploads/other.pdf' }), 409,
    'an existing contract file cannot be replaced during supplementation');
  const supplemented = expectStatus(await supplement({ contractNumber: 'HĐ-E2E-01' }), 200, 'HCTH supplements missing number');
  for (const field of ['contractAttachment', 'selectedSupplier', 'reviewedBy', 'reviewedDate', 'dueDate']) {
    assert.equal(supplemented[field], contractReview[field], `supplement preserves ${field}`);
  }
  expectStatus(await supplement({ contractNumber: 'CHANGED' }), 403, 'completed contract is immutable');

  const legacyPlan = expectStatus(await request('POST', '/api/procurement-plans', {
    token: hcthToken,
    body: { title: 'Kế hoạch đơn nguồn E2E', period: String(annualYear), planType: 'Đột xuất',
      sourceProcurements: [highCostProcurement._id], budgetSource: 'Chi phí hoạt động', reviewBasis: 'Nhu cầu đơn vị' },
  }), 201, 'assemble a single-source plan');
  const updateLegacyPlan = (token, status, fields = {}) => request('PUT', `/api/procurement-plans/${legacyPlan._id}`, {
    token, body: { status, ...fields },
  });
  expectStatus(await updateLegacyPlan(hcthToken, S.waitingApproval), 200, 'submit single-source plan');
  await ProcurementRequest.updateOne({ _id: highCostProcurement._id }, { $unset: { contractAttachment: 1 } });
  expectStatus(await updateLegacyPlan(directorToken, S.directorApproved), 400, 'plan approval rechecks source contract file');
  expectStatus(await supplement({ contractAttachment: '/uploads/contract-e2e.pdf' }), 409, 'submitted plan documents are locked');
  expectStatus(await updateLegacyPlan(directorToken, S.rejected, { rejectionReason: 'Thiếu tệp hợp đồng' }), 200,
    'director can return a plan missing its contract');
  expectStatus(await supplement({ contractAttachment: '/uploads/contract-e2e.pdf' }), 200, 'supplement sole source on a returned plan');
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
  expectStatus(
    await request('POST', `/api/procurements/${lowCostProcurement._id}/import`, {
      token: hcthToken,
      body: {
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
          condition: 'Mới 100%, chạy thử đạt',
          serialNumbers: ['E2E-001', 'E2E-002'],
        }],
      },
    }),
    200,
    'HCTH imports completed procurement into equipment inventory',
  );
  const importedEquipments = await Equipment.find({ name: 'Máy in laser' }).lean();
  assert.equal(importedEquipments.length, 2, 'procurement import creates one equipment per quantity');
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
  expectStatus(
    await request('POST', `/api/maintenance-plans/${maintenancePlan._id}/notice`, {
      token: hcthToken,
      body: {
        noticeDate: new Date().toISOString(),
        attachment: '/uploads/maintenance-notice.pdf',
        note: 'Đã thông báo đơn vị sử dụng',
      },
    }),
    200,
    'HCTH records maintenance notice at least 3 days in advance',
  );
  const completedMaintenancePlan = expectStatus(
    await request('PUT', `/api/maintenance-plans/${maintenancePlan._id}/items/${maintenancePlan.items[0]._id}`, {
      token: hcthToken,
      body: {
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
      },
    }),
    200,
    'HCTH completes and accepts one maintenance item',
  );
  assert.equal(completedMaintenancePlan.status, S.maintenanceDone, 'plan completes when all items are accepted');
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
  const updatedInventoryAudit = expectStatus(
    await request('PATCH', `/api/inventory/audits/${inventoryAudit._id}/items/${encodeURIComponent(equipment.code)}`, {
      token: hcthToken,
      body: {
        expectedRevision: inventoryAudit.revision ?? 0,
        actualStatus: S.poor,
        condition: 32,
        note: 'Đã kiểm tra thực tế, thiết bị xuống cấp',
        recommendation: 'Thanh lý',
      },
    }),
    200,
    'HCTH updates one inventory result before completion',
  );
  assert.equal(updatedInventoryAudit.revision, 1, 'inventory result update advances the revision');
  expectStatus(
    await request('PATCH', `/api/inventory/audits/${inventoryAudit._id}/items/${encodeURIComponent(equipment.code)}`, {
      token: hcthToken,
      body: {
        expectedRevision: inventoryAudit.revision ?? 0,
        actualStatus: S.good,
        condition: 100,
        recommendation: S.no,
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
  assert.equal(equipmentAfterAudit.status, S.poor, 'inventory audit updates equipment status');
  assert.equal(equipmentAfterAudit.condition, 32, 'inventory audit updates equipment condition');
  assert.ok(equipmentAfterAudit.history.some((event) => event.type === 'Kiểm kê'), 'equipment history includes inventory event');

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
      body: { status: S.directorApproved },
    }),
    200,
    'DIRECTOR approves disposal request',
  );
  expectStatus(
    await request('PUT', `/api/inventory/disposals/${disposal._id}`, {
      token: directorToken,
      body: { status: S.disposed },
    }),
    400,
    'DIRECTOR cannot complete disposal after approval',
  );
  expectStatus(
    await request('PUT', `/api/inventory/disposals/${disposal._id}`, {
      token: hcthToken,
      body: { status: S.disposed },
    }),
    200,
    'HCTH completes approved disposal request',
  );

  const equipmentAfterDisposal = await Equipment.findOne({ code: equipment.code }).lean();
  assert.equal(equipmentAfterDisposal.status, S.liquidated, 'disposal marks equipment as liquidated');
  assert.ok(equipmentAfterDisposal.history.some((event) => event.type === S.liquidated), 'equipment history includes disposal event');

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
  expectStatus(
    await request('PUT', `/api/users/${deputyAccount._id}`, {
      token: adminToken,
      body: { approvalDelegation: { isActive: false, scopes: [] } },
    }),
    200,
    'ADMIN can disable deputy procurement delegation while an active director remains',
  );
  const directorAccount = await User.findOne({ username: `${runId}_director` }).lean();
  expectStatus(
    await request('PUT', `/api/users/${directorAccount._id}`, {
      token: adminToken,
      body: { isActive: false },
    }),
    400,
    'ADMIN cannot lock the last active procurement approver',
  );

  await assertLastAdminRace('demote', ({ adminA, adminB, tokenA, tokenB }) => [
    request('PUT', `/api/users/${adminB._id}`, { token: tokenA, body: { role: 'USER' } }),
    request('PUT', `/api/users/${adminA._id}`, { token: tokenB, body: { role: 'USER' } }),
  ]);
  await assertLastAdminRace('lock', ({ adminA, adminB, tokenA, tokenB }) => [
    request('PUT', `/api/users/${adminB._id}`, { token: tokenA, body: { isActive: false } }),
    request('PUT', `/api/users/${adminA._id}`, { token: tokenB, body: { isActive: false } }),
  ]);
  await assertLastAdminRace('delete', ({ adminA, adminB, tokenA, tokenB }) => [
    request('DELETE', `/api/users/${adminB._id}`, { token: tokenA }),
    request('DELETE', `/api/users/${adminA._id}`, { token: tokenB }),
  ]);
}

let failed = false;
let ownsTestDatabase = false;
try {
  await prepareDisposableDatabase();
  ownsTestDatabase = true;
  server = await startServer({ host: '127.0.0.1' });
  await run();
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
