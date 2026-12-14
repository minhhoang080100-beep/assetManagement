import { Router } from 'express';
import mongoose from 'mongoose';
import { registerDepartmentConfirmation } from './departmentConfirmation.js';
import RepairRequest from '../models/RepairRequest.js';
import Equipment from '../models/Equipment.js';
import { officialCodeFilter } from '../helpers/equipmentIdentity.js';
import MaintenancePlan from '../models/MaintenancePlan.js';
import { CLOSED_MAINTENANCE_ITEMS } from '../helpers/maintenanceStatus.js';
import DisposalRequest from '../models/DisposalRequest.js';
import { authMiddleware } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { createRepairSchema, updateRepairSchema } from '../helpers/schemas.js';
import { canAccessDepartment, departmentScopedQuery, forbid, isHcth, requireHcth } from '../helpers/accessControl.js';
import { canApproveWorkflow } from '../helpers/workflowApproval.js';
import { generateSequentialCode } from '../helpers/codeGenerator.js';
import { withTransactionalAudit } from '../helpers/transactionalAudit.js';
import { lockBusinessActor } from '../helpers/businessActor.js';
import { equipmentReadScope, identifiableEquipment } from '../helpers/equipmentReadScope.js';
import { currentRepairRecommendation, recommendationRepairId } from '../helpers/repairRecommendation.js';
import { assertBusinessDayOrder, parseNonFutureWorkflowDate } from '../helpers/workflowDates.js';
import { assertOwnedAttachmentPaths } from '../helpers/attachmentOwnership.js';
import {
  EQUIPMENT_WORKFLOW_TYPES,
  equipmentReferenceFilter,
  releaseEquipmentReservation,
  reservationOwnerFilter,
  reserveEquipment,
  workflowConflictError,
} from '../helpers/equipmentWorkflowReservation.js';

const router = Router();
registerDepartmentConfirmation(router, RepairRequest, 'Phiếu sửa chữa');
const ACTIVE_REPAIR_STATUSES = ['Chờ duyệt', 'Đã tiếp nhận', 'TGĐ phê duyệt', 'Đang sửa chữa'];

async function assertNoCompetingEquipmentWorkflow(equipment, repairId, session) {
  const competingRepair = await RepairRequest.exists({
    ...(repairId ? { _id: { $ne: repairId } } : {}),
    archivedAt: null,
    status: { $in: ACTIVE_REPAIR_STATUSES },
    ...equipmentReferenceFilter(equipment),
  }).session(session);
  const maintenance = competingRepair ? null : await MaintenancePlan.exists({
    archivedAt: null,
    status: { $in: ['Chờ duyệt', 'TGĐ phê duyệt'] },
    items: {
      $elemMatch: {
        status: { $nin: CLOSED_MAINTENANCE_ITEMS },
        ...equipmentReferenceFilter(equipment),
      },
    },
  }).session(session);
  const disposal = (competingRepair || maintenance) ? null : await DisposalRequest.exists({
    status: { $in: ['Chờ duyệt', 'TGĐ phê duyệt'] },
    ...equipmentReferenceFilter(equipment, { idFields: ['equipmentId', 'activeEquipmentId'] }),
  }).session(session);
  if (competingRepair || maintenance || disposal) throw workflowConflictError();
}

const REPAIR_TRANSITIONS = {
  HCTH: {
    'Chờ duyệt': ['Đã tiếp nhận'],
    'TGĐ phê duyệt': ['Đang sửa chữa'],
    'Đang sửa chữa': ['Đã hoàn thành'],
  },
  DIRECTOR: {
    'Đã tiếp nhận': ['TGĐ phê duyệt', 'Từ chối'],
  },
  DEPUTY_DIRECTOR: {
    'Đã tiếp nhận': ['TGĐ phê duyệt', 'Từ chối'],
  },
};

function roleForWorkflow(user) {
  return isHcth(user) ? 'HCTH' : user?.role;
}

function canTransition(user, from, to) {
  return REPAIR_TRANSITIONS[roleForWorkflow(user)]?.[from]?.includes(to) || false;
}

function addYears(dateValue, years) {
  const date = new Date(dateValue);
  date.setFullYear(date.getFullYear() + years);
  return date;
}

router.get('/', authMiddleware, async (req, res, next) => {
  try {
    const repairs = await RepairRequest.find({ ...departmentScopedQuery(req.user, 'REPAIR'), archivedAt: null }).sort({ createdAt: -1 });
    res.json(repairs);
  } catch (error) {
    next(error);
  }
});

router.get('/recommendations/:equipmentId', authMiddleware, async (req, res) => {
  if (!mongoose.isObjectIdOrHexString(req.params.equipmentId)) return res.status(400).json({ message: 'Mã hồ sơ không hợp lệ.' });
  const scope = await equipmentReadScope(req.user);
  const asset = await Equipment.findOne({ $and: [{ _id: req.params.equipmentId }, identifiableEquipment, scope] })
    .select(isHcth(req.user) ? 'name department status archivedAt assetProfile' : '_id').lean();
  if (!asset) return res.status(404).json({ message: 'Không tìm thấy thiết bị trong phạm vi được xem.' });
  const tickets = await RepairRequest.find({ ...departmentScopedQuery(req.user, 'REPAIR'), equipmentId: asset._id,
    ...(!isHcth(req.user) && { archivedAt: null }),
    'sourceAssessment.assessmentId': { $exists: true } }).select('reqCode status assignedTo performedBy solution rejectionReason archivedAt sourceAssessment requestedDate')
    .sort({ requestedDate: -1 }).lean();
  res.set('Cache-Control', 'private, no-store').json({ proposal: isHcth(req.user) ? currentRepairRecommendation(asset) : null, tickets });
});

router.post('/', authMiddleware, validateBody(createRepairSchema), async (req, res, next) => {
  try {
    const requestedDate = new Date();
    const source = req.body.recommendation;
    if (source && !isHcth(req.user)) return forbid(res, 'Chỉ HCTH được lập phiếu từ đánh giá đã duyệt.');
    const sourceId = source && recommendationRepairId(req.body.equipmentId.toLowerCase(), source.id.toLowerCase());
    let repair;
    await withTransactionalAudit(async ({ session, audit }) => {
      if (source) {
        await lockBusinessActor(req.user, session);
        repair = await RepairRequest.findById(sourceId).session(session);
        // Abort this no-op transaction; the existing committed ticket owns the proposal.
        if (repair) throw Object.assign(new Error('Đề nghị đã lập phiếu.'), { linkedRepair: repair });
      }
      const equipment = await Equipment.findOne({
        _id: req.body.equipmentId,
        archivedAt: null,
        status: { $ne: 'Thanh lý' },
      }).session(session);
      if (!equipment) {
        throw Object.assign(new Error('Không tìm thấy thiết bị đang hoạt động trong danh mục tài sản.'), { statusCode: 404 });
      }
      if (!canAccessDepartment(req.user, equipment.department)) {
        throw Object.assign(new Error('Không được báo sửa thiết bị của đơn vị khác.'), { statusCode: 403 });
      }
      let recommendation;
      if (source) {
        recommendation = currentRepairRecommendation(equipment);
        if (recommendation?.id !== source.id.toLowerCase() || recommendation.expectedProfileRevision !== source.expectedProfileRevision) {
          throw Object.assign(new Error('Đánh giá thiết bị đã thay đổi. Hãy mở lại đề nghị trước khi lập phiếu.'), { statusCode: 409 });
        }
        if (req.body.requestType !== 'Sửa chữa') throw Object.assign(new Error('Đề nghị này thuộc quy trình sửa chữa.'), { statusCode: 400 });
      }
      await assertOwnedAttachmentPaths(req.user, [req.body.attachment], {
        requiredDepartment: equipment.department,
        session,
      });
      repair = new RepairRequest({
        ...(recommendation && { _id: sourceId, sourceAssessment: { assessmentId: recommendation.id,
          observedOn: recommendation.observedOn, reportedDepartment: recommendation.reportedDepartment, photos: recommendation.photos } }),
        equipmentId: equipment._id,
        equipmentCode: equipment.code,
        equipmentName: equipment.name,
        department: equipment.department,
        issue: req.body.issue,
        requestType: req.body.requestType,
        requesterName: req.body.requesterName,
        attachment: req.body.attachment,
        requestedDate,
        requestedBy: req.user.username,
        retentionUntil: addYears(requestedDate, 2),
        status: 'Chờ duyệt',
      });
      await assertNoCompetingEquipmentWorkflow(equipment, null, session);
      const reserved = await reserveEquipment({
        equipmentId: equipment._id,
        code: equipment.code,
        department: equipment.department,
        owner: { type: EQUIPMENT_WORKFLOW_TYPES.REPAIR, workflowId: repair._id },
        session,
      });
      if (!reserved) throw workflowConflictError();
      const year = String(new Date().getFullYear()).slice(-2);
      repair.reqCode = await generateSequentialCode({
        key: 'repair',
        prefix: `SC-${year}`,
        model: RepairRequest,
        field: 'reqCode',
        session,
      });
      await repair.save({ session });
      await audit({
        action: 'TẠO MỚI',
        entity: 'Phiếu sửa chữa',
        entityId: repair.reqCode,
        user: req.user.username,
        details: `Tạo BM.HCTH.05.04 cho thiết bị: ${repair.equipmentCode}` + (source ? ' · Đánh giá ' + source.id : ''),
      });
    });
    res.status(201).json(repair);
  } catch (error) {
    if (error.linkedRepair) {
      const existing = error.linkedRepair;
      if (existing.issue !== req.body.issue || existing.requesterName !== req.body.requesterName) {
        return res.status(409).json({ message: 'Đề nghị đã có phiếu ' + existing.reqCode + '. Hãy kiểm tra phiếu đã lập.' });
      }
      return res.json(existing);
    }
    next(error);
  }
});

router.put('/:id', authMiddleware, validateBody(updateRepairSchema), async (req, res, next) => {
  try {
    let result;
    await withTransactionalAudit(async ({ session, audit }) => {
      const repair = await RepairRequest.findOne({ _id: req.params.id, archivedAt: null }).session(session);
      if (!repair) throw Object.assign(new Error('Không tìm thấy phiếu'), { statusCode: 404 });
      if (!canAccessDepartment(req.user, repair.department, 'REPAIR')) {
        throw Object.assign(new Error('Bạn không có quyền thực hiện thao tác này.'), { statusCode: 403 });
      }
      if (!canTransition(req.user, repair.status, req.body.status)) {
        throw Object.assign(new Error(`Không được chuyển trạng thái từ "${repair.status}" sang "${req.body.status}".`), { statusCode: 403 });
      }

      if (['DIRECTOR', 'DEPUTY_DIRECTOR'].includes(req.user.role)) {
        if (!(await canApproveWorkflow(req.user, 'REPAIR', { session }))) {
          throw Object.assign(new Error('Phó Tổng giám đốc chưa có ủy quyền sửa chữa còn hiệu lực.'), { statusCode: 403 });
        }
      }

      // A legacy/orphan request must still be rejectable with a complete trace.
      // Requiring a canonical asset before rejection would leave bad data stuck
      // forever and contradict the release cleanup procedure.
      if (req.body.status === 'Từ chối') {
        repair.rejectionReason = req.body.rejectionReason;
        repair.rejectedBy = req.user.username;
        repair.rejectedDate = new Date();
        repair.status = 'Từ chối';
        await repair.save({ session });
        await releaseEquipmentReservation({
          equipmentId: repair.equipmentId,
          owner: { type: EQUIPMENT_WORKFLOW_TYPES.REPAIR, workflowId: repair._id },
          session,
        });
        result = repair;
        await audit({
          action: 'TỪ CHỐI',
          entity: 'Phiếu sửa chữa',
          entityId: result.reqCode,
          user: req.user.username,
          details: `Cập nhật trạng thái phiếu sửa chữa: ${result.status}; lý do: ${result.rejectionReason}`,
        });
        return;
      }

      let equipment;
      if (repair.equipmentId) {
        equipment = await Equipment.findOne({
          _id: repair.equipmentId,
          ...officialCodeFilter(repair.equipmentCode),
          archivedAt: null,
          status: { $ne: 'Thanh lý' },
        }).session(session);
      } else {
        // Safe legacy backfill: equipment.code is globally unique and the
        // department must still match the original repair request.
        equipment = await Equipment.findOne({
          ...officialCodeFilter(repair.equipmentCode),
          department: repair.department,
          archivedAt: null,
          status: { $ne: 'Thanh lý' },
        }).session(session);
        if (equipment) repair.equipmentId = equipment._id;
      }
      if (!equipment || equipment.department !== repair.department) {
        throw Object.assign(new Error('Thiết bị liên kết không còn hợp lệ hoặc đã đổi đơn vị.'), { statusCode: 409 });
      }
      const reservationOwner = { type: EQUIPMENT_WORKFLOW_TYPES.REPAIR, workflowId: repair._id };
      await assertNoCompetingEquipmentWorkflow(equipment, repair._id, session);
      equipment = await reserveEquipment({
        equipmentId: equipment._id,
        code: repair.equipmentCode,
        department: repair.department,
        owner: reservationOwner,
        session,
      });
      if (!equipment) throw workflowConflictError();

      if (isHcth(req.user) && req.body.status === 'Đã tiếp nhận') {
        if (!req.body.hcthAssessment || !String(req.body.hcthProposal || '').trim()) {
          throw Object.assign(new Error('HCTH phải ghi kết quả kiểm tra và đề xuất xử lý.'), { statusCode: 400 });
        }
        repair.hcthAssessment = req.body.hcthAssessment;
        repair.hcthAssessmentNote = req.body.hcthAssessmentNote;
        repair.hcthProposal = req.body.hcthProposal;
        if (req.body.assignedTo) repair.assignedTo = req.body.assignedTo;
        repair.assessedBy = req.user.username;
        repair.assessedDate = new Date();
        repair.receivedDate = new Date();
        repair.receiptSlaDeadline = new Date(repair.requestedDate.getTime() + 24 * 60 * 60 * 1000);
        repair.dueDate = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
      }

      if (req.body.status === 'TGĐ phê duyệt') {
        repair.approvedDate = new Date();
        repair.approvedBy = req.user.username;
      }
      if (req.body.status === 'Đang sửa chữa') {
        repair.startedDate = new Date();
        equipment.status = 'Đang sửa chữa';
        await equipment.save({ session });
      }

      if (req.body.status === 'Đã hoàn thành') {
        if (!String(req.body.solution || '').trim() || !String(req.body.performedBy || '').trim() || !req.body.acceptance) {
          throw Object.assign(new Error('Cần giải pháp, người thực hiện và biên bản nghiệm thu BM.HCTH.05.03.'), { statusCode: 400 });
        }
        if (req.body.acceptance.testResult !== 'Đạt') {
          throw Object.assign(new Error('Chỉ được hoàn thành khi kiểm tra vận hành đạt yêu cầu.'), { statusCode: 400 });
        }
        await assertOwnedAttachmentPaths(req.user, [req.body.acceptance.attachment], {
          session,
          requireHcthUpload: true,
        });

        const completedAt = parseNonFutureWorkflowDate(
          req.body.completedDate || new Date(),
          'Ngày hoàn tất sửa chữa',
        );
        const acceptanceAt = parseNonFutureWorkflowDate(
          req.body.acceptance.acceptanceDate,
          'Ngày nghiệm thu sửa chữa',
        );
        assertBusinessDayOrder(completedAt, repair.startedDate ?? repair.approvedDate ?? repair.receivedDate ?? repair.requestedDate,
          'Ngày hoàn tất sửa chữa không được trước ngày bắt đầu sửa chữa hoặc mốc xử lý đã ghi trên phiếu.');
        assertBusinessDayOrder(acceptanceAt, completedAt, 'Ngày nghiệm thu sửa chữa không được trước ngày hoàn tất sửa chữa.');

        repair.solution = req.body.solution;
        repair.cost = req.body.cost ?? repair.cost;
        repair.performedBy = req.body.performedBy;
        repair.completedDate = completedAt;
        repair.acceptance = {
          ...req.body.acceptance,
          acceptanceDate: acceptanceAt,
        };
        const costText = repair.cost ? ` Chi phí: ${repair.cost.toLocaleString('vi-VN')} VNĐ.` : '';
        const updatedEquipment = await Equipment.findOneAndUpdate(
          {
            _id: equipment._id,
            archivedAt: null,
            status: { $ne: 'Thanh lý' },
            ...reservationOwnerFilter(reservationOwner),
          },
          {
            $set: { status: 'Tốt' },
            $unset: { workflowReservation: 1 },
            $push: {
              history: {
                date: repair.completedDate,
                type: repair.requestType,
                sourceId: `repair:${repair._id}`,
                description: `Khắc phục: ${repair.issue}. Giải pháp: ${repair.solution}.${costText} Nghiệm thu: ${repair.acceptance.acceptanceNote}. Mã phiếu: ${repair.reqCode}`,
              },
            },
          },
          { returnDocument: 'after', runValidators: true, session },
        );
        if (!updatedEquipment) throw workflowConflictError();
      }

      repair.status = req.body.status;
      await repair.save({ session });
      result = repair;
      await audit({
        action: 'CẬP NHẬT',
        entity: 'Phiếu sửa chữa',
        entityId: result.reqCode,
        user: req.user.username,
        details: `Cập nhật trạng thái phiếu sửa chữa: ${result.status}`,
      });
    });
    res.json(result);
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
    next(error);
  }
});

router.delete('/:id', authMiddleware, requireHcth, async (req, res, next) => {
  try {
    let result;
    await withTransactionalAudit(async ({ session, audit }) => {
      const current = await RepairRequest.findOne({ _id: req.params.id, archivedAt: null }).session(session);
      if (!current) throw Object.assign(new Error('Không tìm thấy phiếu sửa chữa'), { statusCode: 404 });
      if (!['Chờ duyệt', 'Từ chối', 'Đã hoàn thành'].includes(current.status)) {
        throw Object.assign(new Error('Không được lưu trữ phiếu khi thiết bị đang trong quy trình sửa chữa.'), { statusCode: 400 });
      }
      result = await RepairRequest.findOneAndUpdate(
        { _id: current._id, status: current.status, archivedAt: null },
        { archivedAt: new Date(), archivedBy: req.user.username, archiveReason: String(req.query.reason || 'Lưu trữ hồ sơ') },
        { returnDocument: 'after', session },
      );
      if (!result) throw Object.assign(new Error('Phiếu vừa thay đổi; vui lòng tải lại.'), { statusCode: 409 });
      await releaseEquipmentReservation({
        equipmentId: current.equipmentId,
        owner: { type: EQUIPMENT_WORKFLOW_TYPES.REPAIR, workflowId: current._id },
        session,
      });
      await audit({
        action: 'LƯU TRỮ',
        entity: 'Phiếu sửa chữa',
        entityId: result.reqCode,
        user: req.user.username,
        details: `Lưu trữ phiếu sửa chữa: ${result.equipmentCode}`,
      });
    });
    res.json({ message: 'Đã chuyển phiếu sửa chữa vào kho lưu trữ' });
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
    next(error);
  }
});

export default router;
