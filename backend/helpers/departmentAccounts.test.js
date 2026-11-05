import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDepartmentAccounts,
  buildSystemAdminAccount,
} from './departmentAccounts.js';

test('HCTH department seed account is not a system administrator', () => {
  const accounts = buildDepartmentAccounts('hash');
  const hcth = accounts.find((account) => account.username === 'admin_hcth');
  assert.ok(hcth);
  assert.equal(hcth.role, 'HCTH');
  assert.equal(accounts.some((account) => account.role === 'ADMIN'), false);
});

test('system administrator seed is a separate explicit account', () => {
  const admin = buildSystemAdminAccount('hash');
  assert.equal(admin.username, 'system_admin');
  assert.equal(admin.role, 'ADMIN');
  assert.notEqual(admin.username, 'admin_hcth');
});
