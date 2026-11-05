import { Router } from 'express';
import MaintenancePlan from '../models/MaintenancePlan.js';
import RepairRequest from '../models/RepairRequest.js';
import Equipment from '../models/Equipment.js';
import { authMiddleware } from '../middleware/auth.js';
import logAudit from '../helpers/logAudit.js';
import { validateBody } from '../middleware/validate.js';
import {
  createMaintenancePlanSchema,
  editMaintenancePlanSchema,
  maintenanceItemCompletionSchema,
  maintenanceNoticeSchema,
  updateMaintenancePlanSchema,
} from '../helpers/schemas.js';
import { forbid, isApprover, isHcth, requireHcth } from '../helpers/accessControl.js';
import { canApproveWorkflow } from '../helpers/workflowApproval.js';
import { generateSequentialCode } from '../helpers/codeGenerator.js';
import { withBestEffortTransaction } from '../helpers/transaction.js';
import { isWithinCompletionSla, parseNonFutureWorkflowDate } from '../helpers/workflowDates.js';
import { requiresLateMaintenanceReason } from '../helpers/maintenanceTimeline.js';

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
    await plan.save();
    await logAudit(
      'TẠO MỚI',
      'Kế hoạch bảo dưỡng',
      plan._id.toString(),
      req.user.username,
      `Lập BM.HCTH.05.07: ${plan.title}${latePlanningReason ? `. Lý do lập muộn: ${latePlanningReason}` : ''}`,
    );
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
    for (const field of ['title', 'period', 'planYear', 'estimatedBudget', 'budgetSource']) {
      if (req.body[field] !== undefined) plan[field] = req.body[field];
    }
    plan.latePlanningReason = latePlanningReason || undefined;
    plan.status = 'Đang lập';
    plan.rejectionReason = undefined;
    plan.approvedBy = undefined;
    plan.approvedDate = undefined;
    await plan.save();
    await logAudit(
      'ĐIỀU CHỈNH',
      'Kế hoạch bảo dưỡng',
      plan._id.toString(),
      req.user.username,
      `Điều chỉnh kế hoạch bị trả lại: ${plan.title}${latePlanningReason ? `. Lý do lập muộn: ${latePlanningReason}` : ''}`,
    );
    res.json(plan);
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
    next(error);
  }
});

router.put('/:id', authMiddleware, validateBody(updateMaintenancePlanSchema), async (req, res, next) => {
  try {
    const plan = await MaintenancePlan.findOne({ _id: req.params.id, archivedAt: null });
    if (!plan) return res.status(404).json({ message: 'Không tìm thấy kế hoạch' });
    if (!canTransition(req.user, plan.status, req.body.status)) {
      return forbid(res, `Không được chuyển trạng thái từ "${plan.status}" sang "${req.body.status}".`);
    }

    if (isApprover(req.user)) {
      if (!(await canApproveWorkflow(req.user, 'MAINTENANCE'))) {
        return forbid(res, 'Phó Tổng giám đốc chưa có ủy quyền bảo dưỡng còn hiệu lực.');
      }
      if (req.body.status === 'Từ chối' && !String(req.body.rejectionReason || '').trim()) {
        return res.status(400).json({ message: 'Cần ghi rõ lý do từ chối kế hoạch.' });
      }
    }

    if (isHcth(req.user) && req.body.status === 'Chờ duyệt') {
      if (plan.estimatedBudget === undefined || !plan.budgetSource
        || plan.items.some((item) => !item.equipmentId || !item.scheduledDate)) {
        return res.status(409).json({
          message: 'Kế hoạch cũ thiếu liên kết thiết bị/dự toán/lịch. Hãy điều chỉnh và lưu lại trước khi trình duyệt.',
        });
      }
      plan.dueDate = new Date(Date.now() + THREE_DAYS_MS);
    }
    if (isHcth(req.user) && req.body.status === 'Đang lập') {
      plan.rejectionReason = undefined;
      plan.approvedBy = undefined;
      plan.approvedDate = undefined;
    }
    if (isApprover(req.user) && req.body.status === 'TGĐ phê duyệt') {
      plan.approvedBy = req.user.username;
      plan.approvedDate = new Date();
      plan.rejectionReason = undefined;
    }
    if (isApprover(req.user) && req.body.status === 'Từ chối') {
      plan.rejectionReason = req.body.rejectionReason;
      plan.approvedBy = req.user.username;
      plan.approvedDate = new Date();
    }
    plan.status = req.body.status;
    await plan.save();
    await logAudit('CẬP NHẬT', 'Kế hoạch bảo dưỡng', plan._id.toString(), req.user.username, `Cập nhật kế hoạch: ${plan.status}`);
    res.json(plan);
  } catch (error) {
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
    plan.notification = {
      noticeDate,
      attachment: req.body.attachment,
      note: req.body.note,
      createdBy: req.user.username,
      createdAt: new Date(),
    };
    await plan.save();
    await logAudit('THÔNG BÁO', 'Kế hoạch bảo dưỡng', plan._id.toString(), req.user.username, `Thông báo bảo dưỡng trước 03 ngày: ${plan.title}`);
    res.json(plan);
  } catch (error) {
    next(error);
  }
});

router.put('/:id/items/:itemId', authMiddleware, requireHcth, validateBody(maintenanceItemCompletionSchema), async (req, res, next) => {
  try {
    let result;
    let repairCreated;
    let repairCode;
    if (req.body.requiresRepair) {
      const year = String(new Date().getFullYear()).slice(-2);
      repairCode = await generateSequentialCode({ key: 'repair', prefix: `SC-${year}`, model: RepairRequest, field: 'reqCode' });
    }

    await withBestEffortTransaction(async (session) => {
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
        return;
      }
      if (req.body.acceptance.testResult !== 'Đạt') {
        throw Object.assign(new Error('Chỉ được hoàn thành khi kiểm tra vận hành đạt yêu cầu.'), { statusCode: 400 });
      }

      const equipment = await Equipment.findOne({
        _id: item.equipmentId,
        code: item.equipmentCode,
        archivedAt: null,
        status: { $ne: 'Thanh lý' },
      }).session(session);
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

      equipment.history.push({
        date: completedDate,
        type: 'Bảo dưỡng',
        description: `${item.content}. Kết quả: ${item.result}. Nghiệm thu: ${item.acceptance.acceptanceNote}. KH: ${plan.title}`,
      });

      if (req.body.requiresRepair) {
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
        await repairCreated.save({ session });
        item.repairRequestId = repairCreated._id;
      }

      await equipment.save({ session });
      if (plan.items.every((candidate) => candidate.status === 'Đã thực hiện')) {
        plan.status = 'Đã thực hiện';
      }
      await plan.save({ session });
      result = plan;
    });

    await logAudit('BẢO DƯỠNG', 'Kế hoạch bảo dưỡng', result._id.toString(), req.user.username, `Hoàn thành nghiệm thu một thiết bị trong kế hoạch: ${result.title}`);
    if (repairCreated) {
      await logAudit('TẠO MỚI', 'Phiếu sửa chữa', repairCreated.reqCode, req.user.username, `Tự động lập BM.HCTH.05.04 từ bảo dưỡng: ${repairCreated.equipmentCode}`);
    }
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
    plan.archivedAt = new Date();
    plan.archivedBy = req.user.username;
    plan.archiveReason = String(req.query.reason || 'Lưu trữ hồ sơ');
    await plan.save();
    await logAudit('LƯU TRỮ', 'Kế hoạch bảo dưỡng', plan._id.toString(), req.user.username, `Lưu trữ kế hoạch: ${plan.title}`);
    res.json({ message: 'Đã chuyển kế hoạch bảo dưỡng vào kho lưu trữ' });
  } catch (error) {
    next(error);
  }
});

export default router;
