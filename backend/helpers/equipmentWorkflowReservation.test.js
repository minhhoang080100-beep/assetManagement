import assert from 'node:assert/strict';
import test from 'node:test';
import {
  EQUIPMENT_WORKFLOW_TYPES,
  disposalEquipmentLockId,
  equipmentReferenceFilter,
  reservationAvailableFilter,
  reservationMatches,
  reservationOwnerFilter,
  reservationReleaseFilter,
  unreservedEquipmentFilter,
} from './equipmentWorkflowReservation.js';

test('equipment reservation admits only an empty slot or the exact same workflow owner', () => {
  const owner = {
    type: EQUIPMENT_WORKFLOW_TYPES.MAINTENANCE,
    workflowId: 'plan-a',
    itemId: 'item-a',
  };
  const filter = reservationAvailableFilter(owner);
  assert.deepEqual(filter.$or[0], { 'workflowReservation.workflowId': { $exists: false } });
  assert.deepEqual(filter.$or[1], { 'workflowReservation.workflowId': null });
  assert.deepEqual(filter.$or[2], reservationOwnerFilter(owner));
  assert.equal(filter.$or.some((entry) => entry['workflowReservation.workflowId'] === 'plan-b'), false);
});

test('reservation identity includes maintenance item and cannot be inherited by another workflow', () => {
  const reservation = { type: 'MAINTENANCE', workflowId: 'plan-a', itemId: 'item-a' };
  assert.equal(reservationMatches(reservation, reservation), true);
  assert.equal(reservationMatches(reservation, { ...reservation, itemId: 'item-b' }), false);
  assert.equal(reservationMatches(reservation, { type: 'REPAIR', workflowId: 'plan-a' }), false);
});

test('generic equipment mutations can require a truly unreserved asset', () => {
  const filter = unreservedEquipmentFilter();
  assert.equal(filter.$or.length, 2);
  assert.equal(filter.$or.some((entry) => entry['workflowReservation.type']), false);
});

test('legacy workflow references match canonical ids, normalized codes and disposal active ids', () => {
  const equipment = { _id: 'asset-1', code: 'VP.HCTH-MT.25-001' };
  const filter = equipmentReferenceFilter(equipment, {
    idFields: ['equipmentId', 'activeEquipmentId'],
  });
  assert.deepEqual(filter.$or.slice(0, 2), [
    { equipmentId: 'asset-1' },
    { activeEquipmentId: 'asset-1' },
  ]);
  const codePattern = filter.$or[2].equipmentCode;
  assert.equal(codePattern.test('  vp.hcth-mt.25-001  '), true);
  assert.equal(codePattern.test('VPXHCTH-MT.25-001'), false);

  const equipmentLookup = equipmentReferenceFilter(
    { code: '  VP.HCTH-MT.25-001  ' },
    { idFields: [], codeField: 'code' },
  );
  assert.equal(equipmentLookup.$or.length, 1);
  assert.equal(equipmentLookup.$or[0].code.test('vp.hcth-mt.25-001'), true);
});

test('terminal cleanup can release a legacy reservation by exact owner without equipmentId', () => {
  const owner = {
    type: EQUIPMENT_WORKFLOW_TYPES.MAINTENANCE,
    workflowId: 'plan-a',
    itemId: 'item-a',
  };
  assert.deepEqual(reservationReleaseFilter({ owner }), reservationOwnerFilter(owner));
  assert.deepEqual(
    reservationReleaseFilter({ equipmentId: 'stale-or-wrong-asset', owner }),
    reservationOwnerFilter(owner),
  );
  assert.notDeepEqual(
    reservationReleaseFilter({ owner }),
    reservationOwnerFilter({ ...owner, itemId: 'item-b' }),
  );
});

test('active disposal lock identity wins over a stale legacy equipmentId', () => {
  assert.equal(
    disposalEquipmentLockId({ activeEquipmentId: 'locked-asset', equipmentId: 'stale-asset' }),
    'locked-asset',
  );
  assert.equal(disposalEquipmentLockId({ equipmentId: 'canonical-asset' }), 'canonical-asset');
});
