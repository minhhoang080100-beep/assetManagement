import assert from 'node:assert/strict';
import test from 'node:test';
import { isApprover, isHcth } from './accessControl.js';
import { APPROVAL_SCOPES } from './workflowApproval.js';
import { hasCurrentPasswordVersion, normalizePasswordVersion } from '../middleware/auth.js';
import { changePasswordSchema, createUserSchema, loginSchema, resetUserPasswordSchema } from './schemas.js';

test('HCTH legacy role compatibility switch is strict and disabled unless exactly true', () => {
  const oldHcth = process.env.HCTH_LEGACY_ADMIN_COMPAT;
  try {
    delete process.env.HCTH_LEGACY_ADMIN_COMPAT;
    assert.equal(isHcth({ role: 'ADMIN' }), false);

    process.env.HCTH_LEGACY_ADMIN_COMPAT = 'false';
    assert.equal(isHcth({ role: 'ADMIN' }), false);

    process.env.HCTH_LEGACY_ADMIN_COMPAT = 'true';
    assert.equal(isHcth({ role: 'ADMIN' }), true);
  } finally {
    if (oldHcth === undefined) delete process.env.HCTH_LEGACY_ADMIN_COMPAT;
    else process.env.HCTH_LEGACY_ADMIN_COMPAT = oldHcth;
  }
});

test('disposal is an explicit delegation scope', () => {
  assert.equal(APPROVAL_SCOPES.includes('DISPOSAL'), true);
  const now = new Date('2026-11-23T03:00:00.000Z');
  assert.equal(isApprover({ role: 'DIRECTOR', isActive: true }, now), true);
  assert.equal(isApprover({
    role: 'DEPUTY_DIRECTOR',
    isActive: true,
    approvalDelegation: { isActive: true, scopes: ['DISPOSAL'] },
  }, now), false);
  assert.equal(isApprover({
    role: 'DEPUTY_DIRECTOR',
    isActive: true,
    approvalDelegation: {
      isActive: true,
      reference: '15/UQ-CNT',
      validFrom: '2026-11-01',
      validUntil: '2026-11-30',
      scopes: ['DISPOSAL'],
    },
  }, now), true);
});

test('legacy users start at password version zero but legacy JWTs are rejected', () => {
  assert.equal(normalizePasswordVersion({}), 0);
  assert.equal(hasCurrentPasswordVersion({}, {}), false);
  assert.equal(hasCurrentPasswordVersion({ passwordVersion: 0 }, {}), true);
  assert.equal(hasCurrentPasswordVersion({ passwordVersion: 0 }, { passwordVersion: 1 }), false);
});

test('new and reset passwords follow the release password policy', () => {
  const strong = 'MatkhauRieng!2026';
  const expectedUpdatedAt = '2026-12-04T09:00:00.000Z';
  const validResetPassword = password => resetUserPasswordSchema.safeParse({ password, expectedUpdatedAt }).success;
  assert.equal(changePasswordSchema.safeParse({ currentPassword: 'old', newPassword: strong }).success, true);
  assert.equal(validResetPassword(strong), true);
  assert.equal(resetUserPasswordSchema.safeParse({ password: strong }).success, false);
  assert.equal(resetUserPasswordSchema.safeParse({ password: strong, expectedUpdatedAt: null }).success, true);
  assert.equal(createUserSchema.safeParse({
    username: 'release_user',
    accessReason: 'Quyết định phân công thử nghiệm',
    password: strong,
    fullName: 'Release User',
    role: 'USER',
    department: 'Đơn vị kiểm thử',
  }).success, true);
  assert.equal(validResetPassword('short'), false);
  assert.equal(validResetPassword('KhongKyTuDacBiet2026'), false);
  assert.equal(validResetPassword('KhongCoChuSo!'), false);
  const exactly72Bytes = `A1!${'x'.repeat(69)}`;
  const over72AsciiBytes = `${exactly72Bytes}a`;
  const over72Utf8Bytes = `A1!${'đ'.repeat(35)}`;
  assert.equal(Buffer.byteLength(exactly72Bytes, 'utf8'), 72);
  assert.equal(validResetPassword(exactly72Bytes), true);
  assert.equal(validResetPassword(over72AsciiBytes), false);
  assert.equal(validResetPassword(over72Utf8Bytes), false);
  assert.equal(validResetPassword(`${exactly72Bytes}first`), false);
  assert.equal(validResetPassword(`${exactly72Bytes}second`), false);
});

test('password inputs preserve deliberate leading and trailing spaces consistently', () => {
  const exactPassword = ' StrongPassw0rd! ';
  const login = loginSchema.parse({ username: ' user ', password: exactPassword });
  const change = changePasswordSchema.parse({
    currentPassword: exactPassword,
    newPassword: ' AnotherPassw0rd! ',
  });

  assert.equal(login.username, 'user');
  assert.equal(login.password, exactPassword);
  assert.equal(change.currentPassword, exactPassword);
  assert.equal(change.newPassword, ' AnotherPassw0rd! ');
});
