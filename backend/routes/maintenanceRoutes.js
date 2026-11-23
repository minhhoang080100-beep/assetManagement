import { Router } from 'express';
import MaintenancePlan from '../models/MaintenancePlan.js';
import RepairRequest from '../models/RepairRequest.js';
import Equipment from '../models/Equipment.js';
import DisposalRequest from '../models/DisposalRequest.js';
import { authMiddleware } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import {
  createMaintenancePlanSchema,
  editMaintenancePlanSchema,
  maintenanceItemCompletionSchema,
  maintenanceNoticeSchema,
  updateMaintenancePlanSchema,
} from '../helpers/schemas.js';
import { isApprover, isHcth, requireHcth } from '../helpers/accessControl.js';
import { canApproveWorkflow } from '../helpers/workflowApproval.js';
import { generateSequentialCode } from '../helpers/codeGenerator.js';
import { withTransactionalAudit } from '../helpers/transactionalAudit.js';
import { isWithinCompletionSla, parseNonFutureWorkflowDate } from '../helpers/workflowDates.js';
import { requiresLateMaintenanceReason } from '../helpers/maintenanceTimeline.js';
import { concurrentWriteMessage, snapshotVersionFilter } from '../helpers/optimisticWrite.js';
import { assertOwnedAttachmentPaths } from '../helpers/attachmentOwnership.js';
import {
  EQUIPMENT_WORKFLOW_TYPES,
  equipmentReferenceFilter,
  releaseEquipmentReservation,
  reservationOwnerFilter,
  reservationValue,
  reserveEquipment,
  workflowConflictError,
} from '../helpers/equipmentWorkflowReservation.js';
import { clearCurrentRejection, recordRejectionTrace } from '../helpers/rejectionTrace.js';

const router = Router();
const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;
const TWO_DAYS_MS = 2 * 24 * 60 * 60 * 1000;

const MAINTENANCE_TRANSITIONS = {
  HCTH: {
    'Đang lập': ['Chờ duyệt'],
    'Từ chối': ['Đang lập'],
  },
  DIRECTOR: {
    'Chờ duyệt': ['TGĐ phê duyệt', 'Từ chối'],
  },
  DEPUTY_DIRECTOR: {
    'Chờ duyệt': ['TGĐ phê duyệt', 'Từ chối'],
  },
};

function roleForWorkflow(user) {
  return isHcth(user) ? 'HCTH' : user?.role;
}

function canTransition(user, from, to) {
  return MAINTENANCE_TRANSITIONS[roleForWorkflow(user)]?.[from]?.includes(to) || false;
}

function addYears(dateValue, years) {
  const date = new Date(dateValue);
  date.setFullYear(date.getFullYear() + years);
  return date;
}

const maintenanceReservationOwner = (plan, item) => ({
  type: EQUIPMENT_WORKFLOW_TYPES.MAINTENANCE,
  workflowId: plan._id,
  itemId: item._id,
});

async function assertNoCompetingMaintenanceWorkflow(plan, item, session) {
  const repair = await RepairRequest.exists({
    archivedAt: null,
    status: { $in: ['Chờ duyệt', 'Đã tiếp nhận', 'TGĐ phê duyệt', 'Đang sửa chữa'] },
    ...equipmentReferenceFilter({ _id: item.equipmentId, code: item.equipmentCode }),
  }).session(session);
  const disposal = repair ? null : await DisposalRequest.exists({
    status: { $in: ['Chờ duyệt', 'TGĐ phê duyệt'] },
    ...equipmentReferenceFilter(
      { _id: item.equipmentId, code: item.equipmentCode },
      { idFields: ['equipmentId', 'activeEquipmentId'] },
    ),
  }).session(session);
  const competingPlan = (repair || disposal) ? null : await MaintenancePlan.exists({
    _id: { $ne: plan._id },
    archivedAt: null,
    status: { $in: ['Chờ duyệt', 'TGĐ phê duyệt'] },
    items: {
      $elemMatch: {
        status: { $ne: 'Đã thực hiện' },
        ...equipmentReferenceFilter({ _id: item.equipmentId, code: item.equipmentCode }),
      },
    },
  }).session(session);
  if (repair || disposal || competingPlan) throw workflowConflictError();
}

async function validateMaintenanceItems(plan, session, { claim = false } = {}) {
  for (const item of plan.items) {
    if (!item.equipmentId) {
      throw Object.assign(new Error('Dòng kế hoạch cũ chưa liên kết tài sản; cần điều chỉnh trước khi trình/duyệt.'), { statusCode: 409 });
    }
    if (item.status === 'Đã thực hiện') continue;
    await assertNoCompetingMaintenanceWorkflow(plan, item, session);
    const owner = maintenanceReservationOwner(plan, item);
    const equipment = claim
      ? await reserveEquipment({
        equipmentId: item.equipmentId,
        code: item.equipmentCode,
        department: item.department,
        owner,
        session,
      })
      : await Equipment.findOne({
        _id: item.equipmentId,
        code: item.equipmentCode,
        department: item.department,
        archivedAt: null,
        status: { $ne: 'Thanh lý' },
        ...reservationOwnerFilter(owner),
      }).session(session);
    if (!equipment) {
      throw Object.assign(
        new Error(`Tài sản ${item.equipmentCode || ''} đã thay đổi, không còn hoạt động hoặc đang thuộc quy trình khác.`),
        { statusCode: 409 },
      );
    }
  }
}

async function releaseMaintenanceReservations(plan, session) {
  for (const item of plan.items) {
    await releaseEquipmentReservation({
      equipmentId: item.equipmentId,
      owner: maintenanceReservationOwner(plan, item),
      session,
    });
  }
}

router.get('/', authMiddleware, async (req, res, next) => {
  try {
    if (isHcth(req.user) || isApprover(req.user)) {
      const plans = await MaintenancePlan.find({ archivedAt: null }).sort({ createdAt: -1 });
      return res.json(plans);
    }
    const plans = await MaintenancePlan.find({
      archivedAt: null,
      'items.department': req.user.department,
    }).sort({ createdAt: -1 }).lean();
    return res.json(plans.map((plan) => ({
      ...plan,
      items: plan.items.filter((item) => item.department === req.user.department),
    })));
  } catch (error) {
    next(error);
  }
});

router.post('/', authMiddleware, requireHcth, validateBody(createMaintenancePlanSchema), async (req, res, next) => {
  try {
    const latePlanningReason = String(req.body.latePlanningReason || '').trim();
    if (requiresLateMaintenanceReason(req.body.planYear) && !latePlanningReason) {
      return res.status(400).json({
        message: 'Kế hoạch năm hiện tại/quá khứ lập sau ngày 31/03 phải ghi rõ lý do lập muộn.',
      });
    }
    const equipmentIds = req.body.items.map((item) => String(item.equipmentId));
    if (new Set(equipmentIds).size !== equipmentIds.length) {
      return res.status(400).json({ message: 'Một thiết bị không được lặp trong cùng kế hoạch bảo dưỡng.' });
    }
    const equipments = await Equipment.find({
      _id: { $in: equipmentIds },
      archivedAt: null,
      status: { $ne: 'Thanh lý' },
    });
    if (equipments.length !== equipmentIds.length) {
      return res.status(400).json({ message: 'Một số thiết bị không tồn tại trong danh mục tài sản.' });
    }
    if (equipments.some((equipment) => equipment.status === 'Thanh lý')) {
      return res.status(400).json({ message: 'Không được lập kế hoạch cho thiết bị đã thanh lý.' });
    }
    const equipmentById = new Map(equipments.map((equipment) => [String(equipment._id), equipment]));
    const items = req.body.items.map((item) => {
      const equipment = equipmentById.get(String(item.equipmentId));
      const scheduledDate = new Date(item.scheduledDate);
      if (scheduledDate.getFullYear() !== req.body.planYear) {
        throw Object.assign(new Error(`Lịch của ${equipment.code} không thuộc năm kế hoạch ${req.body.planYear}.`), { statusCode: 400 });
      }
      return {
        equipmentId: equipment._id,
        equipmentCode: equipment.code,
        equipmentName: equipment.name,
        department: equipment.department,
        content: item.content,
        scheduledDate,
        manufacturerRecommendation: item.manufacturerRecommendation,
        status: 'Chưa thực hiện',
      };
    });
    const createdAt = new Date();
    const plan = new MaintenancePlan({
      title: req.body.title,
      period: req.body.period,
      planYear: req.body.planYear,
      estimatedBudget: req.body.estimatedBudget,
      budgetSource: req.body.budgetSource,
      latePlanningReason: latePlanningReason || undefined,
      department: req.user.department,
      createdBy: req.user.username,
      items,
      retentionUntil: addYears(createdAt, 10),
      status: 'Đang lập',
    });
    await withTransactionalAudit(async ({ session, audit }) => {
      await plan.save({ session });
      await audit({
        action: 'TẠO MỚI',
        entity: 'Kế hoạch bảo dưỡng',
        entityId: plan._id.toString(),
        user: req.user.username,
        details: `Lập BM.HCTH.05.07: ${plan.title}${latePlanningReason ? `. Lý do lập muộn: ${latePlanningReason}` : ''}`,
      });
    });
    res.status(201).json(plan);
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
    next(error);
  }
});

router.patch('/:id', authMiddleware, requireHcth, validateBody(editMaintenancePlanSchema), async (req, res, next) => {
  try {
    const plan = await MaintenancePlan.findOne({ _id: req.params.id, archivedAt: null });
    if (!plan) return res.status(404).json({ message: 'Không tìm thấy kế hoạch' });
    if (!['Đang lập', 'Từ chối'].includes(plan.status)) {
      return res.status(400).json({ message: 'Chỉ được điều chỉnh kế hoạch đang lập hoặc bị từ chối.' });
    }
    const originalStatus = plan.status;
    const planYear = req.body.planYear ?? plan.planYear;
    const latePlanningReason = req.body.latePlanningReason !== undefined
      ? String(req.body.latePlanningReason || '').trim()
      : String(plan.latePlanningReason || '').trim();
    if (requiresLateMaintenanceReason(planYear) && !latePlanningReason) {
      return res.status(400).json({
        message: 'Kế hoạch năm hiện tại/quá khứ điều chỉnh sau ngày 31/03 phải ghi rõ lý do lập muộn.',
      });
    }
    if (req.body.items) {
      const equipmentIds = req.body.items.map((item) => String(item.equipmentId));
      if (new Set(equipmentIds).size !== equipmentIds.length) {
        return res.status(400).json({ message: 'Một thiết bị không được lặp trong cùng kế hoạch.' });
      }
      const equipments = await Equipment.find({
        _id: { $in: equipmentIds },
        archivedAt: null,
        status: { $ne: 'Thanh lý' },
      });
      if (equipments.length !== equipmentIds.length) {
        return res.status(400).json({ message: 'Thiết bị không tồn tại hoặc đã thanh lý.' });
      }
      const equipmentById = new Map(equipments.map((equipment) => [String(equipment._id), equipment]));
      plan.items = req.body.items.map((item) => {
        const equipment = equipmentById.get(String(item.equipmentId));
        const scheduledDate = new Date(item.scheduledDate);
        if (scheduledDate.getFullYear() !== planYear) {
          throw Object.assign(new Error(`Lịch của ${equipment.code} không thuộc năm kế hoạch ${planYear}.`), { statusCode: 400 });
        }
        return {
          equipmentId: equipment._id,
          equipmentCode: equipment.code,
          equipmentName: equipment.name,
          department: equipment.department,
          content: item.content,
          scheduledDate,
          manufacturerRecommendation: item.manufacturerRecommendation,
          status: 'Chưa thực hiện',
        };
      });
    }
    const changes = { status: 'Đang lập' };
    for (const field of ['title', 'period', 'planYear', 'estimatedBudget', 'budgetSource']) {
      if (req.body[field] !== undefined) changes[field] = req.body[field];
    }
    if (req.body.items) changes.items = plan.items.map((item) => item.toObject());
    if (latePlanningReason) changes.latePlanningReason = latePlanningReason;
    const unsetFields = {
      rejectionReason: 1,
      rejectedBy: 1,
      rejectedDate: 1,
      approvedBy: 1,
      approvedDate: 1,
      ...(!latePlanningReason ? { latePlanningReason: 1 } : {}),
    };
    const updated = await withTransactionalAudit(async ({ session, audit }) => {
      const changed = await MaintenancePlan.findOneAndUpdate(
        {
          _id: plan._id,
          archivedAt: null,
          status: originalStatus,
          ...snapshotVersionFilter(plan),
        },
        { $set: changes, $unset: unsetFields },
        { returnDocument: 'after', runValidators: true, session },
      );
      if (!changed) {
        throw Object.assign(new Error(concurrentWriteMessage('Kế hoạch bảo dưỡng')), { statusCode: 409 });
      }
      await audit({
        action: 'ĐIỀU CHỈNH',
        entity: 'Kế hoạch bảo dưỡng',
        entityId: changed._id.toString(),
        user: req.user.username,
        details: `Điều chỉnh kế hoạch bị trả lại: ${changed.title}${latePlanningReason ? `. Lý do lập muộn: ${latePlanningReason}` : ''}`,
      });
      return changed;
    });
    res.json(updated);
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
    next(error);
  }
});

router.put('/:id', authMiddleware, validateBody(updateMaintenancePlanSchema), async (req, res, next) => {
  try {
    let updated;
    await withTransactionalAudit(async ({ session, audit }) => {
      const plan = await MaintenancePlan.findOne({ _id: req.params.id, archivedAt: null }).session(session);
      if (!plan) throw Object.assign(new Error('Không tìm thấy kế hoạch'), { statusCode: 404 });
      const originalStatus = plan.status;
      if (!canTransition(req.user, plan.status, req.body.status)) {
        throw Object.assign(
          new Error(`Không được chuyển trạng thái từ "${plan.status}" sang "${req.body.status}".`),
          { statusCode: 403 },
        );
      }

      if (isApprover(req.user)) {
        if (!(await canApproveWorkflow(req.user, 'MAINTENANCE', { session }))) {
          throw Object.assign(new Error('Phó Tổng giám đốc chưa có ủy quyền bảo dưỡng còn hiệu lực.'), { statusCode: 403 });
        }
        if (req.body.status === 'Từ chối' && !String(req.body.rejectionReason || '').trim()) {
          throw Object.assign(new Error('Cần ghi rõ lý do từ chối kế hoạch.'), { statusCode: 400 });
        }
      }

      const changes = { status: req.body.status };
      const unsetFields = {};
      let rejectionTrace;
      if (isHcth(req.user) && req.body.status === 'Chờ duyệt') {
        if (plan.estimatedBudget === undefined || !plan.budgetSource
          || plan.items.some((item) => !item.equipmentId || !item.scheduledDate)) {
          throw Object.assign(
            new Error('Kế hoạch cũ thiếu liên kết thiết bị/dự toán/lịch. Hãy điều chỉnh và lưu lại trước khi trình duyệt.'),
            { statusCode: 409 },
          );
        }
        await validateMaintenanceItems(plan, session, { claim: true });
        changes.dueDate = new Date(Date.now() + THREE_DAYS_MS);
      }
      if (isHcth(req.user) && req.body.status === 'Đang lập') {
        clearCurrentRejection(plan);
        Object.assign(unsetFields, {
          rejectionReason: 1,
          rejectedBy: 1,
          rejectedDate: 1,
          approvedBy: 1,
          approvedDate: 1,
        });
      }
      if (isApprover(req.user) && req.body.status === 'TGĐ phê duyệt') {
        await validateMaintenanceItems(plan, session);
        clearCurrentRejection(plan);
        changes.approvedBy = req.user.username;
        changes.approvedDate = new Date();
        Object.assign(unsetFields, { rejectionReason: 1, rejectedBy: 1, rejectedDate: 1 });
      }
      if (isApprover(req.user) && req.body.status === 'Từ chối') {
        rejectionTrace = recordRejectionTrace(plan, {
          reason: req.body.rejectionReason,
          rejectedBy: req.user.username,
        });
        Object.assign(changes, {
          rejectionReason: rejectionTrace.reason,
          rejectedBy: rejectionTrace.rejectedBy,
          rejectedDate: rejectionTrace.rejectedDate,
        });
        Object.assign(unsetFields, { approvedBy: 1, approvedDate: 1 });
        await releaseMaintenanceReservations(plan, session);
      }
      updated = await MaintenancePlan.findOneAndUpdate(
        {
          _id: plan._id,
          archivedAt: null,
          status: originalStatus,
          ...snapshotVersionFilter(plan),
        },
        {
          $set: changes,
          ...(rejectionTrace ? { $push: { rejectionHistory: rejectionTrace } } : {}),
          ...(Object.keys(unsetFields).length > 0 ? { $unset: unsetFields } : {}),
        },
        { returnDocument: 'after', runValidators: true, session },
      );
      if (!updated) {
        throw Object.assign(new Error(concurrentWriteMessage('Kế hoạch bảo dưỡng')), { statusCode: 409 });
      }
      await audit({
        action: updated.status === 'Từ chối' ? 'TỪ CHỐI' : 'CẬP NHẬT',
        entity: 'Kế hoạch bảo dưỡng',
        entityId: updated._id.toString(),
        user: req.user.username,
        details: `Cập nhật kế hoạch: ${updated.status}${updated.rejectionReason ? `; lý do: ${updated.rejectionReason}` : ''}`,
      });
    });
    res.json(updated);
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
    next(error);
  }
});

router.post('/:id/notice', authMiddleware, requireHcth, validateBody(maintenanceNoticeSchema), async (req, res, next) => {
  try {
    const plan = await MaintenancePlan.findOne({ _id: req.params.id, archivedAt: null });
    if (!plan) return res.status(404).json({ message: 'Không tìm thấy kế hoạch' });
    if (plan.status !== 'TGĐ phê duyệt') {
      return res.status(400).json({ message: 'Chỉ được thông báo sau khi kế hoạch được phê duyệt.' });
    }
    const noticeDate = new Date(req.body.noticeDate);
    if (noticeDate.getTime() > Date.now()) {
      return res.status(400).json({ message: 'Ngày thông báo không được ở tương lai.' });
    }
    const earliestSchedule = Math.min(...plan.items.map((item) => new Date(item.scheduledDate).getTime()));
    if (noticeDate.getTime() > earliestSchedule - THREE_DAYS_MS) {
      return res.status(400).json({ message: 'Phải thông báo cho đơn vị sử dụng trước lịch bảo dưỡng ít nhất 03 ngày.' });
    }
    await assertOwnedAttachmentPaths(req.user, [req.body.attachment], {
      requireHcthUpload: true,
    });
    const notification = {
      noticeDate,
      attachment: req.body.attachment,
      note: req.body.note,
      createdBy: req.user.username,
      createdAt: new Date(),
    };
    const updated = await withTransactionalAudit(async ({ session, audit }) => {
      const changed = await MaintenancePlan.findOneAndUpdate(
        {
          _id: plan._id,
          archivedAt: null,
          status: 'TGĐ phê duyệt',
          ...snapshotVersionFilter(plan),
        },
        { $set: { notification } },
        { returnDocument: 'after', runValidators: true, session },
      );
      if (!changed) {
        throw Object.assign(new Error(concurrentWriteMessage('Kế hoạch bảo dưỡng')), { statusCode: 409 });
      }
      await audit({
        action: 'THÔNG BÁO',
        entity: 'Kế hoạch bảo dưỡng',
        entityId: changed._id.toString(),
        user: req.user.username,
        details: `Thông báo bảo dưỡng trước 03 ngày: ${changed.title}`,
      });
      return changed;
    });
    res.json(updated);
  } catch (error) {
    next(error);
  }
});

router.put('/:id/items/:itemId', authMiddleware, requireHcth, validateBody(maintenanceItemCompletionSchema), async (req, res, next) => {
  try {
    let result;
    let repairCreated;
    let repairCode;

    await withTransactionalAudit(async ({ session, audit }) => {
      const plan = await MaintenancePlan.findOne({ _id: req.params.id, archivedAt: null }).session(session);
      if (!plan) throw Object.assign(new Error('Không tìm thấy kế hoạch'), { statusCode: 404 });
      if (plan.status !== 'TGĐ phê duyệt') {
        throw Object.assign(new Error('Kế hoạch chưa được phê duyệt hoặc đã hoàn tất.'), { statusCode: 400 });
      }
      if (!plan.notification?.noticeDate || !plan.notification?.attachment) {
        throw Object.assign(new Error('Chưa có bằng chứng thông báo trước 03 ngày.'), { statusCode: 400 });
      }
      const item = plan.items.id(req.params.itemId);
      if (!item) throw Object.assign(new Error('Không tìm thấy thiết bị trong kế hoạch.'), { statusCode: 404 });
      if (!item.equipmentId) {
        throw Object.assign(new Error('Dòng kế hoạch cũ chưa liên kết tài sản; cần điều chỉnh kế hoạch trước.'), { statusCode: 409 });
      }
      if (item.status === 'Đã thực hiện') {
        result = plan;
        await audit({
          action: 'CẬP NHẬT',
          entity: 'Kế hoạch bảo dưỡng',
          entityId: plan._id.toString(),
          user: req.user.username,
          details: `Yêu cầu hoàn tất lặp lại cho thiết bị đã nghiệm thu: ${item.equipmentCode}`,
        });
        return;
      }
      if (req.body.acceptance.testResult !== 'Đạt') {
        throw Object.assign(new Error('Chỉ được hoàn thành khi kiểm tra vận hành đạt yêu cầu.'), { statusCode: 400 });
      }
      await assertOwnedAttachmentPaths(req.user, [req.body.acceptance.attachment], {
        session,
        requireHcthUpload: true,
      });

      await assertNoCompetingMaintenanceWorkflow(plan, item, session);
      const maintenanceOwner = maintenanceReservationOwner(plan, item);
      const equipment = await reserveEquipment({
        equipmentId: item.equipmentId,
        code: item.equipmentCode,
        department: item.department,
        owner: maintenanceOwner,
        session,
      });
      if (!equipment || equipment.department !== item.department) {
        throw Object.assign(new Error('Thiết bị liên kết không còn hợp lệ hoặc đã đổi đơn vị.'), { statusCode: 409 });
      }

      const historyUpdatedAt = new Date();
      const completedDate = parseNonFutureWorkflowDate(
        req.body.completedDate,
        'Ngày hoàn tất bảo dưỡng',
        historyUpdatedAt,
      );
      const acceptanceDate = parseNonFutureWorkflowDate(
        req.body.acceptance.acceptanceDate,
        'Ngày nghiệm thu bảo dưỡng',
        historyUpdatedAt,
      );
      item.status = 'Đã thực hiện';
      item.result = req.body.result;
      item.performedBy = req.body.performedBy;
      item.completedDate = completedDate;
      item.note = req.body.note;
      item.acceptance = {
        ...req.body.acceptance,
        acceptanceDate,
      };
      item.requiresRepair = req.body.requiresRepair;
      item.historyUpdatedAt = historyUpdatedAt;
      item.historyUpdatedWithinSla = isWithinCompletionSla(completedDate, historyUpdatedAt, TWO_DAYS_MS);

      if (req.body.requiresRepair) {
        const year = String(new Date().getFullYear()).slice(-2);
        repairCode = await generateSequentialCode({
          key: 'repair',
          prefix: `SC-${year}`,
          model: RepairRequest,
          field: 'reqCode',
          session,
        });
        repairCreated = new RepairRequest({
          reqCode: repairCode,
          equipmentId: equipment._id,
          equipmentCode: equipment.code,
          equipmentName: equipment.name,
          department: equipment.department,
          issue: req.body.repairIssue,
          requestType: 'Thay thế linh kiện',
          requestedDate: new Date(),
          requestedBy: req.user.username,
          requesterName: req.user.username,
          originMaintenancePlanId: plan._id,
          originMaintenanceItemId: item._id,
          retentionUntil: addYears(new Date(), 2),
          status: 'Chờ duyệt',
        });
        item.repairRequestId = repairCreated._id;
      }
      const equipmentUpdate = {
        $push: {
          history: {
            date: completedDate,
            type: 'Bảo dưỡng',
            sourceId: `maintenance:${plan._id}:${item._id}`,
            description: `${item.content}. Kết quả: ${item.result}. Nghiệm thu: ${item.acceptance.acceptanceNote}. KH: ${plan.title}`,
          },
        },
        ...(repairCreated
          ? {
            $set: {
              workflowReservation: reservationValue({
                type: EQUIPMENT_WORKFLOW_TYPES.REPAIR,
                workflowId: repairCreated._id,
              }),
            },
          }
          : { $unset: { workflowReservation: 1 } }),
      };
      const updatedEquipment = await Equipment.findOneAndUpdate(
        {
          _id: equipment._id,
          archivedAt: null,
          status: { $ne: 'Thanh lý' },
          ...reservationOwnerFilter(maintenanceOwner),
        },
        equipmentUpdate,
        { returnDocument: 'after', runValidators: true, session },
      );
      if (!updatedEquipment) throw workflowConflictError();
      if (repairCreated) await repairCreated.save({ session });
      if (plan.items.every((candidate) => candidate.status === 'Đã thực hiện')) {
        plan.status = 'Đã thực hiện';
      }
      await plan.save({ session });
      result = plan;
      await audit({
        action: 'BẢO DƯỠNG',
        entity: 'Kế hoạch bảo dưỡng',
        entityId: result._id.toString(),
        user: req.user.username,
        details: `Hoàn thành nghiệm thu một thiết bị trong kế hoạch: ${result.title}`,
      });
      if (repairCreated) {
        await audit({
          action: 'TẠO MỚI',
          entity: 'Phiếu sửa chữa',
          entityId: repairCreated.reqCode,
          user: req.user.username,
          details: `Tự động lập BM.HCTH.05.04 từ bảo dưỡng: ${repairCreated.equipmentCode}`,
        });
      }
    });
    res.json(result);
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
    next(error);
  }
});

router.delete('/:id', authMiddleware, requireHcth, async (req, res, next) => {
  try {
    const plan = await MaintenancePlan.findOne({ _id: req.params.id, archivedAt: null });
    if (!plan) return res.status(404).json({ message: 'Không tìm thấy kế hoạch' });
    if (!['Đang lập', 'Từ chối', 'Đã thực hiện'].includes(plan.status)) {
      return res.status(400).json({ message: 'Không được lưu trữ kế hoạch đang chờ duyệt hoặc đang thực hiện.' });
    }
    const archived = await withTransactionalAudit(async ({ session, audit }) => {
      const changed = await MaintenancePlan.findOneAndUpdate(
        {
          _id: plan._id,
          archivedAt: null,
          status: plan.status,
          ...snapshotVersionFilter(plan),
        },
        {
          $set: {
            archivedAt: new Date(),
            archivedBy: req.user.username,
            archiveReason: String(req.query.reason || 'Lưu trữ hồ sơ'),
          },
        },
        { returnDocument: 'after', runValidators: true, session },
      );
      if (!changed) {
        throw Object.assign(new Error(concurrentWriteMessage('Kế hoạch bảo dưỡng')), { statusCode: 409 });
      }
      await audit({
        action: 'LƯU TRỮ',
        entity: 'Kế hoạch bảo dưỡng',
        entityId: changed._id.toString(),
        user: req.user.username,
        details: `Lưu trữ kế hoạch: ${changed.title}`,
      });
      return changed;
    });
    res.json({ message: 'Đã chuyển kế hoạch bảo dưỡng vào kho lưu trữ' });
  } catch (error) {
    next(error);
  }
});

export default router;
