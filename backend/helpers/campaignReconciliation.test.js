import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReconciliation, reconciliationTotals } from './campaignReconciliation.js';

test('separate dispatch, receipt and count times recover a missed quantity and account for goods in transit', () => {
  const hour = h => '2026-10-03T' + String(h).padStart(2, '0') + ':00:00+07:00';
  const campaign = { openedAt: new Date(hour(9)), reconciliations: [] };
  const points = [
    { key: 'a', roomId: 'a', location: 'A', name: 'Ghế', raw: 6, recordedAt: hour(16) },
    { key: 'b', roomId: 'b', location: 'B', name: 'Ghế', raw: 2, recordedAt: hour(16) },
  ];
  const input = { caseKey: 'case', quantity: 4, reference: 'BB-01', line: '01', evidence: 'Phiếu hai bên',
    movedAt: hour(12), arrivedAt: hour(14), source: { key: 'a', countedAt: hour(13) }, destination: { key: 'b', countedAt: hour(11) } };
  const record = fields => buildReconciliation(campaign, points, { ...input, ...fields }, { username: 'hcth' }, new Date(hour(17)));
  const missed = record({});
  assert.deepEqual(reconciliationTotals([missed]).map(r => r.atCutoff), [10, 2]);
  const transit = record({ movedAt: hour(8) });
  assert.equal(transit.inTransitAtCutoff, 4);
  assert.deepEqual(reconciliationTotals([transit]).map(r => r.atCutoff), [6, 2]);
  assert.throws(() => record({ arrivedAt: hour(10) }), /Giờ nhận/);
  assert.throws(() => record({ source: { key: 'a', countedAt: hour(12) } }), /Giờ đếm/);
});
