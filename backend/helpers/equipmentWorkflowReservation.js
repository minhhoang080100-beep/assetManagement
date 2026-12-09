import Equipment from '../models/Equipment.js';
import { officialCodeFilter } from './equipmentIdentity.js';

export const EQUIPMENT_WORKFLOW_TYPES = Object.freeze({
  REPAIR: 'REPAIR',
  MAINTENANCE: 'MAINTENANCE',
  DISPOSAL: 'DISPOSAL',
});

const asId = (value) => String(value ?? '');
const escapeRegExp = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function equipmentReferenceFilter(
  equipment,
  { idFields = ['equipmentId'], codeField = 'equipmentCode' } = {},
) {
  const codes = [...new Set([equipment?.code, equipment?.legacyCode].map(value => String(value || '').trim()).filter(Boolean))];
  return {
    $or: [
      ...idFields.map((field) => ({ [field]: equipment._id })),
      ...codes.map(code => ({ [codeField]: new RegExp(`^\\s*${escapeRegExp(code)}\\s*$`, 'i') })),
    ],
  };
}

export function historicalEquipmentLookup(code) {
  const label = String(code || '').trim();
  return officialCodeFilter(label && new RegExp(`^\\s*${escapeRegExp(label)}\\s*$`, 'i'));
}

export function reservationOwnerFilter({ type, workflowId, itemId }) {
  const filter = {
    'workflowReservation.type': type,
    'workflowReservation.workflowId': workflowId,
  };
  if (itemId) filter['workflowReservation.itemId'] = itemId;
  return filter;
}

export function reservationReleaseFilter({ owner }) {
  return reservationOwnerFilter(owner);
}

export function disposalEquipmentLockId(disposal) {
  return disposal?.activeEquipmentId || disposal?.equipmentId;
}

export function reservationAvailableFilter(owner) {
  return {
    $or: [
      { 'workflowReservation.workflowId': { $exists: false } },
      { 'workflowReservation.workflowId': null },
      reservationOwnerFilter(owner),
    ],
  };
}

export function reservationMatches(reservation, owner) {
  if (!reservation || reservation.type !== owner.type) return false;
  if (asId(reservation.workflowId) !== asId(owner.workflowId)) return false;
  return !owner.itemId || asId(reservation.itemId) === asId(owner.itemId);
}

export function reservationValue(owner, reservedAt = new Date()) {
  return {
    type: owner.type,
    workflowId: owner.workflowId,
    ...(owner.itemId ? { itemId: owner.itemId } : {}),
    reservedAt,
  };
}

export async function reserveEquipment({
  equipmentId,
  code,
  department,
  owner,
  session,
}) {
  return Equipment.findOneAndUpdate(
    {
      _id: equipmentId,
      ...(code && { $and: [officialCodeFilter(code)] }),
      ...(department ? { department } : {}),
      archivedAt: null,
      status: { $ne: 'Thanh lý' },
      ...reservationAvailableFilter(owner),
    },
    { $set: { workflowReservation: reservationValue(owner) } },
    { returnDocument: 'after', runValidators: true, session },
  );
}

export async function releaseEquipmentReservation({ owner, session }) {
  // Legacy workflows may predate equipmentId while a rollout/backfill has
  // already installed the exact reservation. Matching the immutable workflow
  // owner lets terminal cleanup release that reservation without falling back
  // to a mutable code/department reference. updateMany also cleans duplicate
  // owner reservations in already-corrupt legacy data; the audit remains a
  // release blocker until every duplicate workflow is resolved.
  return Equipment.updateMany(
    reservationReleaseFilter({ owner }),
    { $unset: { workflowReservation: 1 } },
    { session },
  );
}

export function unreservedEquipmentFilter() {
  return {
    $or: [
      { 'workflowReservation.workflowId': { $exists: false } },
      { 'workflowReservation.workflowId': null },
    ],
  };
}

export function workflowConflictError() {
  return Object.assign(
    new Error('Tài sản đang được giữ bởi một quy trình sửa chữa, bảo dưỡng hoặc thanh lý khác.'),
    { statusCode: 409 },
  );
}
