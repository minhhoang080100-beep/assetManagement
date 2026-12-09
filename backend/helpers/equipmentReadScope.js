import RepairRequest from '../models/RepairRequest.js';
import MaintenancePlan from '../models/MaintenancePlan.js';
import DisposalRequest from '../models/DisposalRequest.js';
import ProcurementRequest from '../models/ProcurementRequest.js';
import { departmentScopedQuery } from './accessControl.js';
import { canUserApproveScope } from './delegation.js';

const historyScopes = {
  'Bảo dưỡng': 'MAINTENANCE', 'Sửa chữa': 'REPAIR', 'Thay thế linh kiện': 'REPAIR',
  'Nghiệm thu mới': 'PROCUREMENT', 'Nhập kho': 'PROCUREMENT', 'Thanh lý': 'DISPOSAL',
};

// A retired asset's QR remains a read-only historical entry after archival.
export const identifiableEquipment = { $or: [{ archivedAt: null }, { status: 'Thanh lý' }] };

export function visibleEquipment(user, equipment) {
  if (user.role !== 'DEPUTY_DIRECTOR' || equipment.department === user.department) return equipment;
  const asset = equipment.toObject();
  // Profile evidence can describe the unit's rooms, contacts and purchase documents.
  if (asset.assetProfile) {
    delete asset.assetProfile.changes;
    if (!canUserApproveScope(user, 'PROCUREMENT') && asset.assetProfile.values) {
      delete asset.assetProfile.values.purchaseRef;
    }
  }
  // History descriptions contain extracts from business records, including inventory notes.
  asset.history = (asset.history || []).filter(event => canUserApproveScope(user, historyScopes[event.type]));
  if (!canUserApproveScope(user, asset.workflowReservation?.type)) delete asset.workflowReservation;
  if (!canUserApproveScope(user, 'PROCUREMENT')) {
    delete asset.procurementSource;
    delete asset.supplier;
    delete asset.supplierPhone;
  }
  return asset;
}

// Cross-department access requires a stored asset ID. A legacy, unreconciled
// free-text name or code is not evidence that this asset belongs to a dossier.
export async function equipmentReadScope(user) {
  const departmentScope = departmentScopedQuery(user);
  if (user.role !== 'DEPUTY_DIRECTOR') return departmentScope;

  const conditions = [departmentScope];
  const references = [
    ['REPAIR', RepairRequest, 'equipmentId', '_id'],
    ['MAINTENANCE', MaintenancePlan, 'items.equipmentId', '_id'],
    ['DISPOSAL', DisposalRequest, 'equipmentId', '_id'],
    ['DISPOSAL', DisposalRequest, 'activeEquipmentId', '_id'],
    ['PROCUREMENT', ProcurementRequest, 'importedEquipmentIds', '_id'],
    ['PROCUREMENT', ProcurementRequest, '_id', 'procurementSource.requestId'],
  ];
  const lookups = references.filter(([scope]) => canUserApproveScope(user, scope));
  const related = await Promise.all(lookups.map(async ([, model, sourceField, assetField]) => {
    const ids = await model.distinct(sourceField, { archivedAt: null });
    return [assetField, ids.filter(Boolean)];
  }));
  for (const [field, ids] of related) {
    if (ids.length) conditions.push({ [field]: { $in: ids } });
  }
  return conditions.length > 1 ? { $or: conditions } : departmentScope;
}
