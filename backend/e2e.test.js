import assert from 'node:assert/strict';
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
process.env.JWT_SECRET ||= 'codex-e2e-secret';
process.env.PORT = '0';

const [{ default: app }, { default: User }, { default: Equipment }, { default: ProcurementRequest }] = await Promise.all([
  import('./server.js'),
  import('./models/User.js'),
  import('./models/Equipment.js'),
  import('./models/ProcurementRequest.js'),
]);

const server = app.listen(0);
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
    `${label}: expected HTTP ${status}, received ${response.status}. Body: ${response.text}`,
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

async function seedUsers() {
  const passwordHash = await bcrypt.hash(password, 10);
  await User.insertMany([
    { username: `${runId}_admin`, password: passwordHash, fullName: 'E2E Admin', role: 'ADMIN', department: deptA },
    { username: `${runId}_hcth`, password: passwordHash, fullName: 'E2E HCTH', role: 'HCTH', department: deptA },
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
  ]);
}

function quotations() {
  return [
    { supplier: 'Nhà cung cấp A', price: 7300000, attachment: '/uploads/quote-a.pdf', note: 'Đủ hồ sơ' },
    { supplier: 'Nhà cung cấp B', price: 7600000, attachment: '/uploads/quote-b.pdf', note: 'So sánh giá' },
    { supplier: 'Nhà cung cấp C', price: 7500000, attachment: '/uploads/quote-c.pdf', note: 'Đề xuất chọn' },
  ];
}

async function run() {
  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;

  await mongoose.connect(testMongoUri);
  assert.match(mongoose.connection.db.databaseName, /codex_e2e|test|e2e/i);
  await mongoose.connection.dropDatabase();
  await seedUsers();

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

  expectStatus(await request('GET', '/api/users', { token: userToken }), 403, 'USER cannot list accounts');
  const users = expectStatus(await request('GET', '/api/users', { token: adminToken }), 200, 'ADMIN lists accounts');
  assert.ok(users.every((item) => !('password' in item)), 'account list does not expose password hashes');
  const managedUser = expectStatus(
    await request('POST', '/api/users', {
      token: adminToken,
      body: {
        username: `${runId}_managed`,
        password: 'Temp123456',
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
      body: { password: 'Reset123456' },
    }),
    200,
    'ADMIN resets managed account password',
  );
  const managedLogin = await loginWithPassword(`${runId}_managed`, 'Reset123456');
  assert.ok(managedLogin.token, 'managed account can login after password reset');
  expectStatus(
    await request('PUT', `/api/users/${managedUser._id}`, {
      token: adminToken,
      body: { fullName: 'E2E Managed Account Updated', role: 'USER', department: deptB, isActive: false },
    }),
    200,
    'ADMIN locks managed account',
  );
  await loginWithPassword(`${runId}_managed`, 'Reset123456', 403);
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

  const maintainedEquipment = expectStatus(
    await request('POST', `/api/equipments/${equipment.code}/maintenance`, {
      token: hcthToken,
      body: { type: 'Bảo dưỡng', description: 'Bảo dưỡng định kỳ E2E' },
    }),
    200,
    'HCTH records direct maintenance history',
  );
  assert.ok(maintainedEquipment.history.some((event) => event.type === 'Bảo dưỡng'), 'equipment history includes maintenance');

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

  const procurementNotice = expectStatus(
    await request('POST', '/api/procurement-notices', {
      token: hcthToken,
      body: {
        targetYear: annualYear,
        title: `Thông báo nhu cầu mua sắm năm ${annualYear}`,
        content: 'Đề nghị các đơn vị lập BM.HCTH.05.01 đúng hạn.',
        attachment: '/uploads/procurement-notice.pdf',
      },
    }),
    201,
    'HCTH creates annual procurement notice draft',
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
        estimatedCost: 30000000,
        items: [{ name: 'Máy chủ', quantity: 1, estimatedPrice: 30000000 }],
      },
    }),
    201,
    'USER creates high-cost procurement request',
  );
  expectStatus(
    await request('PUT', `/api/procurements/${highCostProcurement._id}`, {
      token: hcthToken,
      body: {
        status: S.planned,
        quotations: quotations(),
        selectedSupplier: 'Nhà cung cấp A',
      },
    }),
    400,
    'high-cost procurement requires contract information',
  );
  expectStatus(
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
  expectStatus(
    await request('PUT', `/api/inventory/audits/${inventoryAudit._id}`, {
      token: hcthToken,
      body: { status: S.completed },
    }),
    200,
    'HCTH completes inventory audit',
  );
  expectStatus(
    await request('PUT', `/api/inventory/audits/${inventoryAudit._id}`, {
      token: hcthToken,
      body: { status: S.completed },
    }),
    400,
    'completed inventory audit cannot be completed twice',
  );

  const equipmentAfterAudit = await Equipment.findOne({ code: equipment.code }).lean();
  assert.equal(equipmentAfterAudit.status, S.poor, 'inventory audit updates equipment status');
  assert.equal(equipmentAfterAudit.condition, 35, 'inventory audit updates equipment condition');
  assert.ok(equipmentAfterAudit.history.some((event) => event.type === 'Kiểm kê'), 'equipment history includes inventory event');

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
}

try {
  await run();
  console.log(`E2E PASS: ${dbName}`);
} catch (error) {
  console.error('E2E FAIL:', error);
  process.exitCode = 1;
} finally {
  try {
    if (mongoose.connection.readyState === 1 && /codex_e2e|test|e2e/i.test(mongoose.connection.db.databaseName)) {
      await mongoose.connection.dropDatabase().catch((error) => {
        console.error('E2E cleanup warning:', error.message);
      });
    }
  } finally {
    await mongoose.disconnect().catch(() => {});
    await new Promise((resolve) => server.close(resolve));
  }
}
