import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getMaintenancePlanningDeadline,
  requiresLateMaintenanceReason,
} from './maintenanceTimeline.js';

test('Q1 maintenance deadline is 23:59:59.999 Vietnam time on 31 March', () => {
  assert.equal(getMaintenancePlanningDeadline(2026).toISOString(), '2026-03-31T16:59:59.999Z');
  assert.equal(requiresLateMaintenanceReason(2026, new Date('2026-03-31T16:59:59.999Z')), false);
  assert.equal(requiresLateMaintenanceReason(2026, new Date('2026-03-31T17:00:00.000Z')), true);
});

test('future-year maintenance plans are not late', () => {
  assert.equal(requiresLateMaintenanceReason(2027, new Date('2026-10-14T00:00:00.000Z')), false);
  assert.equal(requiresLateMaintenanceReason(2025, new Date('2026-01-01T00:00:00.000Z')), true);
});
