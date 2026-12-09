import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createIdentity, createSupplementSchema, resubmitSchema, reviewDecision,
  reviewSchema, supplementFields, supplementScope, validatedObservation,
} from './equipmentSupplement.js';
import { buildAssetProfileUpdate } from './assetProfile.js';

const staff = { id: '000000000000000000000001', username: 'user_phong', fullName: 'Tài khoản phòng',
  department: 'Hội trường', role: 'USER', isNamedAccount: false };
const laptop = { code: 'BT.QL-MT.24-001', name: 'Máy tính', department: staff.department };
const now = new Date('2026-02-01T17:15:00Z');
const photo = '/uploads/anh-nhan.png';
const submission = overrides => createSupplementSchema.parse({
  requestId: 'e8660d33-d7c4-41eb-97b4-cd4a2ba68528',
  reporterName: 'Nguyễn Hà', source: 'Nhãn sau máy', observedOn: '2026-02-02', values: { ram: '16 GB' }, ...overrides,
});
const decision = overrides => reviewSchema.parse({ expectedRevision: 0, action: 'accept',
  expectedProfileRevision: 0, acceptedFields: ['ram'], ...overrides });

test('có thể gửi riêng một thông số đúng loại hoặc một ảnh từ thiết bị đã nhận diện', () => {
  assert.deepEqual(validatedObservation(submission(), laptop, staff, now).values, { ram: '16 GB' });
  assert.deepEqual(validatedObservation(submission({ values: {}, photos: [photo] }), laptop, staff, now).photos, [photo]);
  assert.throws(() => validatedObservation(submission({ values: {} }), laptop, staff, now));
  assert.throws(() => validatedObservation(submission({ values: { material: 'Gỗ' } }), laptop, staff, now));
  for (const field of ['code', 'department', 'price', 'purchaseYear', 'tagLocation', 'parentCode', 'status']) {
    assert.ok(!Object.hasOwn(supplementFields.commonFields, field));
    assert.throws(() => validatedObservation(submission({ values: { [field]: 'x' } }), laptop, staff, now));
  }
});

test('nhân viên khai báo người quan sát cho tài khoản phòng và hệ thống lấy tên xác thực cho tài khoản cá nhân', () => {
  assert.throws(() => validatedObservation(submission({ reporterName: undefined }), laptop, staff, now));
  assert.equal(validatedObservation(submission(), laptop, staff, now).submittedByName, 'Nguyễn Hà');
  const named = validatedObservation(submission(), laptop, { ...staff, fullName: 'Tên cá nhân', isNamedAccount: true }, now);
  assert.equal(named.submittedByName, 'Tên cá nhân');
  assert.equal(named.submittedById, staff.id);
  assert.throws(() => validatedObservation(submission({ observedOn: '2026-02-03' }), laptop, staff, now));
});

test('thiết bị chưa nhận diện có tên và vị trí tại phòng, không nhận mã hay thông số của loại giả định', () => {
  const body = submission({ equipmentName: 'Máy trên bàn', values: { observedLocation: 'Phòng 2' } });
  assert.equal(validatedObservation(body, null, staff, now).equipmentName, 'Máy trên bàn');
  assert.throws(() => validatedObservation({ ...body, values: {}, photos: [photo] }, null, staff, now));
  assert.throws(() => validatedObservation({ ...body, equipmentName: undefined }, null, staff, now));
  assert.throws(() => validatedObservation({ ...body, values: { ...body.values, ram: '8 GB' } }, null, staff, now));
  assert.deepEqual(supplementScope(staff), { department: staff.department });
  assert.deepEqual(supplementScope({ ...staff, role: 'HCTH' }), {});
  assert.equal(supplementScope({ ...staff, role: 'DEPUTY_DIRECTOR' }), null);
});

test('từ chối trường trống, đường dẫn ngoài, ảnh trùng và ghi đè quyền, đơn vị hay trạng thái', () => {
  for (const overrides of [{ values: { ram: ' ' } }, { acceptedFields: [] }, { department: staff.department },
    { photos: ['https://outside.invalid/s.png'] }, { photos: ['/uploads/document.pdf'] }, { photos: [photo, photo] }]) {
    assert.throws(() => submission(overrides));
  }
  assert.ok(!resubmitSchema.safeParse({ expectedRevision: 0, ...submission() }).success);
  assert.ok(!reviewSchema.safeParse({ ...decision(), acceptedFields: ['ram', 'ram'] }).success);
});

test('mã gửi lại ổn định theo tài khoản và nội dung thay đổi được phát hiện', () => {
  const initial = submission({ values: { ram: '8 GB', model: 'M' } });
  const first = createIdentity(staff, initial);
  const reordered = createIdentity(staff, { ...initial, values: { model: 'M', ram: '8 GB' } });
  assert.deepEqual(first, reordered);
  assert.notEqual(createIdentity({ ...staff, id: 'other' }, initial).id, first.id);
  assert.notEqual(createIdentity(staff, { ...initial, source: 'Đọc trên nhãn' }).fingerprint, first.fingerprint);
});

test('duyệt theo từng trường, yêu cầu lý do cho phần bỏ qua và kiểm soát dữ liệu đưa lên hồ sơ', () => {
  const proposed = { values: { ram: '16 GB', serial: 'SN1' }, photos: [photo] };
  assert.throws(() => reviewDecision(decision({}), proposed));
  assert.equal(reviewDecision(decision({ note: 'Cần ảnh nhãn để xác minh serial' }), proposed), 'ACCEPTED');
  assert.equal(reviewDecision(decision({ acceptedFields: ['ram', 'serial'], acceptedPhotos: [photo] }), proposed), 'ACCEPTED');
  assert.throws(() => reviewDecision(decision({ acceptedFields: ['model'], note: 'x' }), proposed));
  assert.throws(() => reviewDecision(decision({ acceptedFields: [], acceptedPhotos: ['/uploads/other.png'], note: 'x' }), proposed));
  assert.throws(() => reviewDecision(decision({ expectedProfileRevision: undefined }), proposed));
  assert.throws(() => reviewDecision(reviewSchema.parse({ expectedRevision: 1, action: 'clarify' }), proposed));
  assert.equal(reviewDecision(reviewSchema.parse({ expectedRevision: 1, action: 'clarify', note: 'Đọc lại nhãn' }), proposed), 'NEEDS_INFO');
  assert.throws(() => reviewDecision(decision({ action: 'dismiss', note: 'x' }), proposed));
});

test('xác nhận lại ảnh có sẵn tạo lịch sử xác minh mà không nhân đôi ảnh trong hồ sơ', () => {
  const asset = { ...laptop, assetProfile: { typeCode: 'MT', photos: [photo], revision: 1 } };
  const update = buildAssetProfileUpdate(asset, { expectedRevision: 1, values: {}, photos: [photo], source: 'Nhãn',
    observedOn: '2026-01-01', typeCode: 'MT', assessment: 'VERIFIED' }, 'hcth', now, { confirmExistingPhotos: true });
  assert.equal(update.$push['assetProfile.photos'], undefined);
  assert.deepEqual(update.$push['assetProfile.changes'].fields, [{ key: 'photo', before: photo, after: photo }]);
});
