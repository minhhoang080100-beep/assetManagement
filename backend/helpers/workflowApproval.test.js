import assert from 'node:assert/strict';
import test from 'node:test';
import { workflowApproverFilter } from './workflowApproval.js';

test('workflow approver lock filter binds current identity, scope and complete delegation', () => {
  const at = new Date('2026-11-23T03:00:00.000Z');
  const filter = workflowApproverFilter({ id: 'user-id', role: 'DEPUTY_DIRECTOR' }, 'REPAIR', at);
  assert.equal(filter._id, 'user-id');
  assert.equal(filter.role, 'DEPUTY_DIRECTOR');
  assert.equal(filter['approvalDelegation.isActive'], true);
  assert.equal(filter['approvalDelegation.scopes'], 'REPAIR');
  assert.equal(filter['approvalDelegation.validFrom'].$lte, at);
  assert.equal(filter['approvalDelegation.validUntil'].$gte, at);
  assert.match(String(filter['approvalDelegation.reference'].$regex), /\\S/);
});

test('director lock filter remains identity-bound and invalid scopes fail closed', () => {
  const filter = workflowApproverFilter({ id: 'director-id', role: 'DIRECTOR' }, 'DISPOSAL');
  assert.deepEqual(filter, {
    _id: 'director-id',
    role: 'DIRECTOR',
    isActive: { $ne: false },
  });
  assert.equal(workflowApproverFilter({ id: 'director-id', role: 'DIRECTOR' }, 'UNKNOWN'), null);
  assert.equal(workflowApproverFilter({ id: 'admin-id', role: 'ADMIN' }, 'REPAIR'), null);
});
