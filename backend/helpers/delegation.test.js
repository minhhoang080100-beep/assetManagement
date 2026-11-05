import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeDelegation } from './delegation.js';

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
