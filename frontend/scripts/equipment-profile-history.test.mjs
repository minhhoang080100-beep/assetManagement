import assert from 'node:assert/strict';
import test from 'node:test';
import { equipmentProfileOn } from '../src/lib/equipmentProfile.ts';

function observation(observedOn, recordedAt, key, before, after) {
  return { observedOn, recordedAt, source: 'Phiếu kỹ thuật', assessment: 'VERIFIED', username: 'fixture', fields: [{ key, before, after }] };
}

test('as-of profile uses dated evidence and retains the record date of late observations', () => {
  const entries = [
    observation('2025-03-05', '2025-03-05T09:00:00Z', 'ram', '8 GB', '16 GB'),
    observation('2025-02-01', '2025-03-10T09:00:00Z', 'ram', '', '8 GB'),
    observation('2025-03-05', '2025-03-12T09:00:00Z', 'ram', '16 GB', '32 GB'),
    observation('2025-04-01', '2025-04-01T09:00:00Z', 'serial', 'old', ''),
  ];
  assert.equal(equipmentProfileOn(entries, '2024-12-31').facts.size, 0);
  const old = equipmentProfileOn(entries, '2025-02-01').facts;
  assert.equal(old.get('ram').value, '8 GB');
  assert.equal(old.get('ram').recordedAt, '2025-03-10T09:00:00Z');
  assert.equal(old.has('serial'), false);
  const current = equipmentProfileOn(entries, '2025-04-02').facts;
  assert.equal(current.get('ram').value, '32 GB');
  assert.equal(current.get('serial').value, '');
});

test('component membership reflects dated additions and departures only', () => {
  const entries = [
    observation('2025-01-01', '2025-01-01T09:00:00Z', 'component', '', 'MON-A'),
    observation('2025-02-01', '2025-02-02T09:00:00Z', 'component', 'MON-A', ''),
    observation('2025-02-01', '2025-02-03T09:00:00Z', 'component', '', 'MON-B'),
  ];
  assert.deepEqual([...equipmentProfileOn(entries, '2024-12-31').components.keys()], []);
  assert.deepEqual([...equipmentProfileOn(entries, '2025-01-31').components.keys()], ['MON-A']);
  assert.deepEqual([...equipmentProfileOn(entries, '2025-02-02').components.keys()], ['MON-B']);
});
