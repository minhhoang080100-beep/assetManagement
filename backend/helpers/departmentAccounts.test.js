import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertDevelopmentSharedPasswordSeed,
  buildDepartmentAccounts,
  buildSystemAdminAccount,
  SHARED_DEVELOPMENT_PASSWORD_CONFIRMATION,
} from './departmentAccounts.js';

test('HCTH department seed account is not a system administrator', () => {
  const accounts = buildDepartmentAccounts('hash');
  assert.equal(accounts.some((account) => account.department.startsWith('A7 - ')), false);
  const hcth = accounts.find((account) => account.username === 'admin_hcth');
  assert.ok(hcth);
  assert.equal(hcth.role, 'HCTH');
  assert.equal(accounts.some((account) => account.role === 'ADMIN'), false);
  assert.equal(accounts.every((account) => account.mustChangePassword === true), true);
  assert.equal(accounts.every((account) => account.passwordVersion === 0), true);
});

test('system administrator seed is a separate explicit account', () => {
  const admin = buildSystemAdminAccount('hash');
  assert.equal(admin.username, 'system_admin');
  assert.equal(admin.role, 'ADMIN');
  assert.notEqual(admin.username, 'admin_hcth');
  assert.equal(admin.mustChangePassword, true);
  assert.equal(admin.passwordVersion, 0);
});

test('shared seed passwords require an explicit non-production confirmation', () => {
  assert.throws(
    () => assertDevelopmentSharedPasswordSeed({ NODE_ENV: 'production', ALLOW_SHARED_DEVELOPMENT_PASSWORDS: SHARED_DEVELOPMENT_PASSWORD_CONFIRMATION }),
    /production/,
  );
  assert.throws(() => assertDevelopmentSharedPasswordSeed({ NODE_ENV: 'development' }), /ALLOW_SHARED_DEVELOPMENT_PASSWORDS/);
  assert.doesNotThrow(() => assertDevelopmentSharedPasswordSeed({
    NODE_ENV: 'development',
    ALLOW_SHARED_DEVELOPMENT_PASSWORDS: SHARED_DEVELOPMENT_PASSWORD_CONFIRMATION,
  }));
});
