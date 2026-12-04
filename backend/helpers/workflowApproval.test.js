import assert from 'node:assert/strict';
import test from 'node:test';
import { workflowApproverFilter } from './workflowApproval.js';

test('workflow approver lock filter binds current identity, scope and complete delegation', () => {
  const at = new Date('2026-11-23T03:00:00.000Z');
  const filter = workflowApproverFilter({ id: 'user-id', role: 'DEPUTY_DIRECTOR', passwordVersion: 2 }, 'REPAIR', at);
  assert.equal(filter._id, 'user-id');
  assert.equal(filter.role, 'DEPUTY_DIRECTOR');
  assert.equal(filter.passwordVersion, 2);
  assert.equal(filter.mustChangePassword, false);
  assert.equal(filter['approvalDelegation.isActive'], true);
  assert.equal(filter['approvalDelegation.scopes'], 'REPAIR');
  assert.equal(filter['approvalDelegation.validFrom'].$lte, at);
  assert.equal(filter['approvalDelegation.validUntil'].$gte, at);
  assert.match(String(filter['approvalDelegation.reference'].$regex), /\\S/);
});

test('director lock filter remains identity-bound and invalid scopes fail closed', () => {
  const director = { id: 'director-id', role: 'DIRECTOR', passwordVersion: 0 };
  const filter = workflowApproverFilter(director, 'DISPOSAL');
  assert.deepEqual(filter, {
    _id: 'director-id',
    role: 'DIRECTOR',
    isActive: { $ne: false },
    mustChangePassword: false,
    $or: [{ passwordVersion: 0 }, { passwordVersion: { $exists: false } }],
  });
  assert.equal(workflowApproverFilter({ ...director, passwordVersion: undefined }, 'DISPOSAL'), null);
  assert.equal(workflowApproverFilter(director, 'UNKNOWN'), null);
  assert.equal(workflowApproverFilter({ id: 'admin-id', role: 'ADMIN', passwordVersion: 1 }, 'REPAIR'), null);
});
