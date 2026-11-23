import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canUserApproveScope,
  delegationValidationErrors,
  isDelegationActiveForScope,
  normalizeDelegation,
} from './delegation.js';

test('date-only delegation boundaries cover the full Vietnam business day', () => {
  const delegation = normalizeDelegation({
    isActive: true,
    validFrom: '2026-10-14',
    validUntil: '2026-10-15',
    scopes: ['DISPOSAL'],
  });
  assert.equal(delegation.validFrom.toISOString(), '2026-10-13T17:00:00.000Z');
  assert.equal(delegation.validUntil.toISOString(), '2026-10-15T16:59:59.999Z');
});

test('ISO delegation instants are preserved', () => {
  const delegation = normalizeDelegation({
    isActive: true,
    validFrom: '2026-10-14T02:00:00.000Z',
    validUntil: '2026-10-15T02:00:00.000Z',
    scopes: [],
  });
  assert.equal(delegation.validFrom.toISOString(), '2026-10-14T02:00:00.000Z');
  assert.equal(delegation.validUntil.toISOString(), '2026-10-15T02:00:00.000Z');
});

test('deputy authority fails closed unless delegation metadata and scope are complete', () => {
  const now = new Date('2026-10-15T05:00:00.000Z');
  const deputy = {
    role: 'DEPUTY_DIRECTOR',
    isActive: true,
    approvalDelegation: {
      isActive: true,
      reference: '15/UQ-CNT',
      validFrom: '2026-10-14',
      validUntil: '2026-10-15',
      scopes: ['DISPOSAL'],
    },
  };

  assert.equal(canUserApproveScope(deputy, 'DISPOSAL', now), true);
  assert.equal(canUserApproveScope(deputy, 'REPAIR', now), false);
  assert.equal(canUserApproveScope({
    ...deputy,
    approvalDelegation: { isActive: true, scopes: ['DISPOSAL'] },
  }, 'DISPOSAL', now), false);
  assert.equal(isDelegationActiveForScope({
    ...deputy.approvalDelegation,
    reference: '   ',
  }, 'DISPOSAL', now), false);
  assert.equal(canUserApproveScope({ role: 'DIRECTOR', isActive: true }, 'DISPOSAL', now), true);
  assert.equal(canUserApproveScope({ role: 'DIRECTOR', isActive: false }, 'DISPOSAL', now), false);
});

test('invalid or ambiguous delegation scopes invalidate the whole authority record', () => {
  const delegation = {
    isActive: true,
    reference: '15/UQ-CNT',
    validFrom: '2026-10-14',
    validUntil: '2026-10-15',
    scopes: ['DISPOSAL', 'DISPOSAL', 'UNKNOWN'],
  };
  const errors = delegationValidationErrors(delegation);
  assert.ok(errors.includes('phạm vi bị lặp'));
  assert.ok(errors.includes('có phạm vi không hợp lệ'));
  assert.equal(isDelegationActiveForScope(delegation, 'DISPOSAL', new Date('2026-10-15T05:00:00.000Z')), false);
});
