import MaintenancePlan from '../models/MaintenancePlan.js';
import ProcurementNotice from '../models/ProcurementNotice.js';
import ProcurementRequest from '../models/ProcurementRequest.js';
import RepairRequest from '../models/RepairRequest.js';
import AttachmentUpload from '../models/AttachmentUpload.js';
import Equipment from '../models/Equipment.js';
import EquipmentSupplement from '../models/EquipmentSupplement.js';
import { supplementScope } from './equipmentSupplement.js';
import InventoryAudit from '../models/InventoryAudit.js';
import { inventoryReadScope } from './inventoryAccess.js';
import { equipmentReadScope, identifiableEquipment } from './equipmentReadScope.js';
import { canReadWorkflow, departmentScopedQuery, isPrivileged } from './accessControl.js';

function sameDepartment(user, department) {
  return Boolean(user?.department)
    && String(user.department).trim() === String(department || '').trim();
}

function isLegacyOrHcthUpload(upload) {
  return !upload || upload.uploadedAsHcth === true;
}

function isLegacyOrDepartmentUpload(upload, department) {
  return !upload || String(upload.uploadedDepartment || '').trim() === String(department || '').trim();
}

function procurementReferences(document, attachmentPath, upload) {
  if (!document) return false;
  if (document.attachment === attachmentPath
    && isLegacyOrDepartmentUpload(upload, document.department)) return true;
  return isLegacyOrHcthUpload(upload) && (
    document.contractAttachment === attachmentPath
      || document.contractReturns?.some((entry) => entry.contractAttachment === attachmentPath
        || entry.quotations?.some((quote) => quote.attachment === attachmentPath))
      || document.legacyCommercial?.contractAttachment === attachmentPath
      || document.legacyCommercial?.quotations?.some((quote) => quote.attachment === attachmentPath)
      || document.handover?.handoverAttachment === attachmentPath
      || document.handover?.attachment === attachmentPath
      || (document.quotations || []).some((quotation) => quotation.attachment === attachmentPath)
  );
}

function repairReferences(document, attachmentPath, upload) {
  if (!document) return false;
  // Source photos are populated only by the server from the verified assessment.
  if (upload?.path === attachmentPath && document.sourceAssessment?.photos?.includes(attachmentPath)) return true;
  return (document.attachment === attachmentPath
      && isLegacyOrDepartmentUpload(upload, document.department))
    || (document.acceptance?.attachment === attachmentPath
      && isLegacyOrHcthUpload(upload));
}

function noticeReferences(document, attachmentPath, upload) {
  return Boolean(document)
    && isLegacyOrHcthUpload(upload)
    && (document.attachment === attachmentPath
      || document.requestExtension?.attachment === attachmentPath
      || document.planExtension?.attachment === attachmentPath);
}

function canAccessMaintenanceReference(user, document, attachmentPath, privileged, upload) {
  if (!document || !isLegacyOrHcthUpload(upload)) return false;
  if (document.notification?.attachment === attachmentPath) {
    return privileged || (document.items || []).some((item) => sameDepartment(user, item.department));
  }
  return (document.items || []).some((item) => (
    item.acceptance?.attachment === attachmentPath
      && (privileged || sameDepartment(user, item.department))
  ));
}

/**
 * Pure authorization decision, exported so the department/entity rules stay
 * regression-testable without requiring a database connection.
 */
export function canAccessAttachmentReferences(user, attachmentPath, references = {}) {
  // Repair/procurement list routes treat ADMIN as privileged. Notice and
  // maintenance list routes deliberately do not: ADMIN only sees its own
  // department there unless legacy HCTH compatibility is explicitly enabled.
  const repairs = references.repairs || (references.repair ? [references.repair] : []);
  const procurements = references.procurements
    || (references.procurement ? [references.procurement] : []);

  if (repairs.some((repair) => (
    repairReferences(repair, attachmentPath, references.upload)
      && (isPrivileged(user, 'REPAIR') || sameDepartment(user, repair.department))
  ))) return true;

  if (procurements.some((procurement) => (
    procurementReferences(procurement, attachmentPath, references.upload)
      && (isPrivileged(user, 'PROCUREMENT') || sameDepartment(user, procurement.department))
  ))) return true;

  if ((references.notices || []).some((notice) => (
    noticeReferences(notice, attachmentPath, references.upload)
      && (canReadWorkflow(user, 'PROCUREMENT') || notice.status === 'Đã ban hành')
  ))) return true;

  return (references.maintenancePlans || []).some((plan) => (
    canAccessMaintenanceReference(user, plan, attachmentPath, canReadWorkflow(user, 'MAINTENANCE'), references.upload)
  ));
}

export async function canAccessStoredAttachment(user, filename) {
  const attachmentPath = `/uploads/${filename}`;
  const department = String(user?.department || '').trim();
  const noticeScope = canReadWorkflow(user, 'PROCUREMENT') ? {} : { status: 'Đã ban hành' };
  const maintenanceReferences = [
    { 'notification.attachment': attachmentPath },
    { 'items.acceptance.attachment': attachmentPath },
  ];
  const maintenanceScope = canReadWorkflow(user, 'MAINTENANCE')
    ? { $or: maintenanceReferences }
    : {
      $or: [
        {
          $and: [
            { 'notification.attachment': attachmentPath },
            { items: { $elemMatch: { department } } },
          ],
        },
        {
          items: {
            $elemMatch: {
              department,
              'acceptance.attachment': attachmentPath,
            },
          },
        },
      ],
    };

  const [repairs, procurements, notices, maintenancePlans, upload, equipmentPhoto] = await Promise.all([
    RepairRequest.find({
      ...departmentScopedQuery(user, 'REPAIR'),
      $or: [
        { attachment: attachmentPath },
        { 'acceptance.attachment': attachmentPath },
        { 'sourceAssessment.photos': attachmentPath },
      ],
    }).select('department attachment acceptance.attachment sourceAssessment.photos archivedAt').lean().exec(),
    ProcurementRequest.find({
      ...departmentScopedQuery(user, 'PROCUREMENT'),
      $or: [
        { attachment: attachmentPath },
        { contractAttachment: attachmentPath },
        { 'contractReturns.contractAttachment': attachmentPath },
        { 'contractReturns.quotations.attachment': attachmentPath },
        { 'legacyCommercial.contractAttachment': attachmentPath },
        { 'legacyCommercial.quotations.attachment': attachmentPath },
        { 'quotations.attachment': attachmentPath },
        { 'handover.handoverAttachment': attachmentPath },
        { 'handover.attachment': attachmentPath },
      ],
    }).select('department attachment contractAttachment contractReturns.contractAttachment contractReturns.quotations.attachment legacyCommercial.contractAttachment legacyCommercial.quotations.attachment quotations.attachment handover.handoverAttachment handover.attachment archivedAt').lean().exec(),
    ProcurementNotice.find({
      ...noticeScope,
      $or: [
        { attachment: attachmentPath },
        { 'requestExtension.attachment': attachmentPath },
        { 'planExtension.attachment': attachmentPath },
      ],
    }).select('status attachment requestExtension.attachment planExtension.attachment archivedAt').lean().exec(),
    MaintenancePlan.find(maintenanceScope)
      .select('notification.attachment items.department items.acceptance.attachment archivedAt')
      .lean()
      .exec(),
    AttachmentUpload.findById(filename)
      .select('path uploadedBy uploadedDepartment uploadedAsHcth')
      .lean()
      .exec(),
    equipmentReadScope(user).then(scope => Equipment.exists({ $and: [scope, identifiableEquipment], 'assetProfile.photos': attachmentPath })),
  ]);

  if (equipmentPhoto && upload?.path === attachmentPath && upload.uploadedAsHcth) return true;
  if (upload?.path === attachmentPath) {
    const scope = supplementScope(user);
    if (scope && await EquipmentSupplement.exists({
      ...scope, $or: [{ photos: attachmentPath }, { 'history.photos': attachmentPath }],
    })) return true;
    // After a transfer, the receiving department can see photos published to its
    // current equipment profile, without access to the former department's queue.
    if (equipmentPhoto && await EquipmentSupplement.exists({
      status: 'ACCEPTED', resolvedEquipmentId: equipmentPhoto._id, acceptedPhotos: attachmentPath,
    })) return true;
  }
  if (upload?.path === attachmentPath && await InventoryAudit.exists({
    ...inventoryReadScope(user), 'fieldObservations.photo': attachmentPath,
  })) return true;
  return canAccessAttachmentReferences(user, attachmentPath, {
    repairs,
    procurements,
    notices,
    maintenancePlans,
    upload: upload
      ? (upload.path === attachmentPath ? upload : { invalidRegistryRecord: true })
      : undefined,
  });
}

