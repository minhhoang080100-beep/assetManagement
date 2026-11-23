import { Router } from 'express';
import mongoose from 'mongoose';
import ProcurementPlan from '../models/ProcurementPlan.js';
import ProcurementRequest from '../models/ProcurementRequest.js';
import ProcurementNotice from '../models/ProcurementNotice.js';
import { authMiddleware } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { createProcurementPlanSchema, editProcurementPlanSchema, updateProcurementPlanSchema } from '../helpers/schemas.js';
import { forbid, isApprover, isHcth, requireHcth } from '../helpers/accessControl.js';
import { canApproveWorkflow } from '../helpers/workflowApproval.js';
import { withTransactionalAudit } from '../helpers/transactionalAudit.js';
import { getAnnualProcurementDeadlines, isAnnualProcurement, normalizeProcurementYear } from '../helpers/procurementTimeline.js';
import { getEffectiveNoticeDeadline, isPastDeadline } from '../helpers/procurementNotice.js';
import { clearCurrentRejection, recordRejectionTrace } from '../helpers/rejectionTrace.js';
import { CONTRACT_REQUIRED_MESSAGE, missingProcurementContract } from '../helpers/procurementContract.js';

const router = Router();

const PLAN_TRANSITIONS = {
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
  return PLAN_TRANSITIONS[roleForWorkflow(user)]?.[from]?.includes(to) || false;
}

function addYears(dateValue, years) {
  const date = new Date(dateValue);
  date.setFullYear(date.getFullYear() + years);
  return date;
}

router.get('/', authMiddleware, async (req, res, next) => {
  try {
    if (!isHcth(req.user) && !isApprover(req.user)) return forbid(res);
    const plans = await ProcurementPlan.find({ archivedAt: null }).sort({ createdAt: -1 });
    res.json(plans);
  } catch (error) {
    next(error);
  }
});

router.post('/', authMiddleware, requireHcth, validateBody(createProcurementPlanSchema), async (req, res, next) => {
  const uniqueSourceIds = [...new Set(req.body.sourceProcurements.map(String))];
  if (uniqueSourceIds.length !== req.body.sourceProcurements.length) {
    return res.status(400).json({ message: 'Một phiếu đề nghị không được lặp trong cùng kế hoạch.' });
  }

  try {
    let createdPlan;
    await withTransactionalAudit(async ({ session, audit }) => {
      const requests = await ProcurementRequest.find({
        _id: { $in: uniqueSourceIds },
        archivedAt: null,
      }).session(session);
      if (requests.length !== uniqueSourceIds.length) {
        throw Object.assign(new Error('Một số phiếu đề nghị không tồn tại.'), { statusCode: 400 });
      }
      const invalidRequests = requests.filter((request) => request.status !== 'Đã lập kế hoạch');
      if (invalidRequests.length > 0) {
        throw Object.assign(new Error('Chỉ được tổng hợp các phiếu đã được HCTH thẩm định.'), { statusCode: 400 });
      }
      if (requests.some((request) => request.procurementPlanId)) {
        throw Object.assign(new Error('Có phiếu đã thuộc một kế hoạch khác.'), { statusCode: 409 });
      }

      const requestedPlanType = req.body.planType
        || (requests.every((request) => request.procurementType === 'Định kỳ') ? 'Định kỳ' : 'Đột xuất');
      if (requests.some((request) => request.procurementType !== requestedPlanType)) {
        throw Object.assign(new Error('Các phiếu trong một kế hoạch phải cùng loại mua sắm.'), { statusCode: 400 });
      }
      const requestedYear = req.body.targetYear || requests.find((request) => request.targetYear)?.targetYear;
      const targetYear = normalizeProcurementYear(requestedYear);
      if (isAnnualProcurement(requestedPlanType)
        && requests.some((request) => request.targetYear !== targetYear)) {
        throw Object.assign(new Error('Các phiếu định kỳ phải cùng năm kế hoạch.'), { statusCode: 400 });
      }

      const annualDeadlines = getAnnualProcurementDeadlines(targetYear);
      const items = requests.flatMap((request) => request.items.map((item) => ({
        sourceProcurementId: request._id,
        name: item.name,
        unit: item.unit || 'Cái',
        quantity: item.quantity,
        specs: item.specs || '',
        department: request.department,
        estimatedPrice: item.estimatedPrice,
      })));
      const totalEstimatedCost = items.reduce((sum, item) => sum + item.quantity * item.estimatedPrice, 0);
      const planId = new mongoose.Types.ObjectId();
      const createdAt = new Date();
      const plan = new ProcurementPlan({
        _id: planId,
        title: req.body.title,
        period: req.body.period,
        planType: requestedPlanType,
        targetYear,
        planningDeadline: isAnnualProcurement(requestedPlanType) ? annualDeadlines.planDeadline : undefined,
        sourceProcurements: uniqueSourceIds,
        items,
        totalEstimatedCost,
        budgetSource: req.body.budgetSource,
        reviewBasis: req.body.reviewBasis,
        note: req.body.note,
        createdBy: req.user.username,
        retentionUntil: addYears(createdAt, 10),
        status: 'Đang lập',
      });

      const locked = await ProcurementRequest.updateMany(
        {
          _id: { $in: uniqueSourceIds },
          status: 'Đã lập kế hoạch',
          archivedAt: null,
          $or: [{ procurementPlanId: null }, { procurementPlanId: { $exists: false } }],
        },
        { $set: { procurementPlanId: planId } },
        { session },
      );
      if (locked.modifiedCount !== uniqueSourceIds.length) {
        throw Object.assign(new Error('Không thể khóa toàn bộ phiếu; một phiếu vừa được đưa vào kế hoạch khác.'), { statusCode: 409 });
      }
      await plan.save({ session });
      createdPlan = plan;
      await audit({
        action: 'TẠO MỚI',
        entity: 'Kế hoạch mua sắm',
        entityId: plan._id.toString(),
        user: req.user.username,
        details: `Lập kế hoạch mua sắm: ${plan.title}`,
      });
    });

    res.status(201).json(createdPlan);
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
    next(error);
  }
});

// PATCH /api/procurement-plans/:id — điều chỉnh kế hoạch bị trả lại.
router.patch('/:id', authMiddleware, requireHcth, validateBody(editProcurementPlanSchema), async (req, res, next) => {
  try {
    let result;
    await withTransactionalAudit(async ({ session, audit }) => {
      const plan = await ProcurementPlan.findOne({ _id: req.params.id, archivedAt: null }).session(session);
      if (!plan) throw Object.assign(new Error('Không tìm thấy kế hoạch mua sắm'), { statusCode: 404 });
      if (!['Đang lập', 'Từ chối'].includes(plan.status)) {
        throw Object.assign(new Error('Chỉ được điều chỉnh kế hoạch đang lập hoặc bị từ chối.'), { statusCode: 400 });
      }

      if (req.body.sourceProcurements) {
        const sourceIds = [...new Set(req.body.sourceProcurements.map(String))];
        if (sourceIds.length !== req.body.sourceProcurements.length) {
          throw Object.assign(new Error('Một phiếu đề nghị không được lặp trong cùng kế hoạch.'), { statusCode: 400 });
        }
        const requests = await ProcurementRequest.find({ _id: { $in: sourceIds }, archivedAt: null }).session(session);
        if (requests.length !== sourceIds.length) {
          throw Object.assign(new Error('Một số phiếu đề nghị không tồn tại.'), { statusCode: 400 });
        }
        if (requests.some((request) => request.status !== 'Đã lập kế hoạch')) {
          throw Object.assign(new Error('Chỉ được tổng hợp các phiếu đã được HCTH thẩm định.'), { statusCode: 400 });
        }
        if (requests.some((request) => request.procurementType !== plan.planType
          || (isAnnualProcurement(plan.planType) && request.targetYear !== plan.targetYear))) {
          throw Object.assign(new Error('Phiếu điều chỉnh phải cùng loại và năm với kế hoạch.'), { statusCode: 400 });
        }
        if (requests.some((request) => request.procurementPlanId
          && String(request.procurementPlanId) !== String(plan._id))) {
          throw Object.assign(new Error('Có phiếu đã thuộc một kế hoạch khác.'), { statusCode: 409 });
        }

        await ProcurementRequest.updateMany(
          { procurementPlanId: plan._id, _id: { $nin: sourceIds }, status: 'Đã lập kế hoạch' },
          { $unset: { procurementPlanId: 1 } },
          { session },
        );
        await ProcurementRequest.updateMany(
          {
            _id: { $in: sourceIds },
            status: 'Đã lập kế hoạch',
            $or: [{ procurementPlanId: plan._id }, { procurementPlanId: null }, { procurementPlanId: { $exists: false } }],
          },
          { $set: { procurementPlanId: plan._id } },
          { session },
        );
        const lockedCount = await ProcurementRequest.countDocuments({
          _id: { $in: sourceIds },
          procurementPlanId: plan._id,
          status: 'Đã lập kế hoạch',
        }).session(session);
        if (lockedCount !== sourceIds.length) {
          throw Object.assign(new Error('Không thể khóa toàn bộ phiếu cho kế hoạch điều chỉnh.'), { statusCode: 409 });
        }

        plan.sourceProcurements = sourceIds;
        plan.items = requests.flatMap((request) => request.items.map((item) => ({
          sourceProcurementId: request._id,
          name: item.name,
          unit: item.unit || 'Cái',
          quantity: item.quantity,
          specs: item.specs || '',
          department: request.department,
          estimatedPrice: item.estimatedPrice,
        })));
        plan.totalEstimatedCost = plan.items.reduce((sum, item) => sum + item.quantity * item.estimatedPrice, 0);
      }

      for (const field of ['title', 'period', 'budgetSource', 'reviewBasis', 'note']) {
        if (req.body[field] !== undefined) plan[field] = req.body[field];
      }
      plan.status = 'Đang lập';
      plan.approvedBy = undefined;
      plan.approvedDate = undefined;
      await plan.save({ session });
      result = plan;
      await audit({
        action: 'ĐIỀU CHỈNH',
        entity: 'Kế hoạch mua sắm',
        entityId: plan._id.toString(),
        user: req.user.username,
        details: `Điều chỉnh kế hoạch bị trả lại: ${plan.title}${plan.rejectionReason ? `; ý kiến đã xử lý: ${plan.rejectionReason}` : ''}`,
      });
    });
    res.json(result);
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
    next(error);
  }
});

router.put('/:id', authMiddleware, validateBody(updateProcurementPlanSchema), async (req, res, next) => {
  try {
    let result;
    await withTransactionalAudit(async ({ session, audit }) => {
      const plan = await ProcurementPlan.findOne({ _id: req.params.id, archivedAt: null }).session(session);
      if (!plan) throw Object.assign(new Error('Không tìm thấy kế hoạch mua sắm'), { statusCode: 404 });
      if (!canTransition(req.user, plan.status, req.body.status)) {
        throw Object.assign(new Error(`Không được chuyển trạng thái từ "${plan.status}" sang "${req.body.status}".`), { statusCode: 403 });
      }

      if (isApprover(req.user)) {
        if (!(await canApproveWorkflow(req.user, 'PROCUREMENT', { session }))) {
          throw Object.assign(new Error('Phó Tổng giám đốc chưa có ủy quyền mua sắm còn hiệu lực.'), { statusCode: 403 });
        }
        if (req.body.status === 'Từ chối' && !String(req.body.rejectionReason || '').trim()) {
          throw Object.assign(new Error('Cần ghi rõ lý do từ chối kế hoạch.'), { statusCode: 400 });
        }
      }

      if (isHcth(req.user) && req.body.status === 'Chờ duyệt') {
        if (isAnnualProcurement(plan.planType)) {
          const notice = await ProcurementNotice.findOne({
            targetYear: plan.targetYear,
            status: 'Đã ban hành',
          }).session(session);
          if (!notice) {
            throw Object.assign(new Error(`Chưa có thông báo nhu cầu đã ban hành cho năm ${plan.targetYear}.`), { statusCode: 400 });
          }
          const effectiveDeadline = getEffectiveNoticeDeadline(notice, 'PLAN');
          plan.procurementNoticeId = notice._id;
          plan.planningDeadline = effectiveDeadline;
          if (isPastDeadline(new Date(), effectiveDeadline)) {
            if (!String(req.body.lateReason || '').trim()) {
              throw Object.assign(new Error('Trình kế hoạch sau 01/03 (hoặc hạn gia hạn) phải ghi rõ lý do chậm.'), { statusCode: 400 });
            }
            plan.lateSubmission = {
              reason: req.body.lateReason,
              submittedBy: req.user.username,
              submittedAt: new Date(),
              deadline: effectiveDeadline,
            };
          } else {
            plan.lateSubmission = undefined;
          }
        }
        plan.dueDate = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
      }
      if (isHcth(req.user) && req.body.status === 'Đang lập') {
        plan.approvedBy = undefined;
        plan.approvedDate = undefined;
      }
      if (isApprover(req.user) && req.body.status === 'TGĐ phê duyệt') {
        const sources = await ProcurementRequest.find({ _id: { $in: plan.sourceProcurements } })
          .select('title estimatedCost contractNumber contractAttachment').session(session).lean();
        const incomplete = sources.find((source) => missingProcurementContract(source));
        if (incomplete) {
          throw Object.assign(new Error(`${incomplete.title}: ${CONTRACT_REQUIRED_MESSAGE}`), { statusCode: 400 });
        }
        const updated = await ProcurementRequest.updateMany(
          {
            _id: { $in: plan.sourceProcurements },
            procurementPlanId: plan._id,
            status: 'Đã lập kế hoạch',
            archivedAt: null,
          },
          { $set: { status: 'TGĐ phê duyệt', approvedBy: req.user.username, approvedDate: new Date() } },
          { session },
        );
        if (updated.modifiedCount !== plan.sourceProcurements.length) {
          throw Object.assign(new Error('Một số phiếu nguồn đã thay đổi; kế hoạch chưa được phê duyệt.'), { statusCode: 409 });
        }
        plan.approvedBy = req.user.username;
        plan.approvedDate = new Date();
        clearCurrentRejection(plan);
      }
      if (isApprover(req.user) && req.body.status === 'Từ chối') {
        recordRejectionTrace(plan, {
          reason: req.body.rejectionReason,
          rejectedBy: req.user.username,
        });
      }
      plan.status = req.body.status;
      await plan.save({ session });
      result = plan;
      await audit({
        action: plan.lateSubmission && plan.status === 'Chờ duyệt' ? 'TRÌNH MUỘN' : 'CẬP NHẬT',
        entity: 'Kế hoạch mua sắm',
        entityId: plan._id.toString(),
        user: req.user.username,
        details: `Cập nhật kế hoạch mua sắm: ${plan.status}${plan.status === 'Từ chối' ? `; lý do: ${plan.rejectionReason}; người từ chối: ${plan.rejectedBy}` : ''}${plan.lateSubmission && plan.status === 'Chờ duyệt' ? `; lý do muộn: ${plan.lateSubmission.reason}` : ''}`,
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
    let archivedPlan;
    await withTransactionalAudit(async ({ session, audit }) => {
      const plan = await ProcurementPlan.findOne({ _id: req.params.id, archivedAt: null }).session(session);
      if (!plan) throw Object.assign(new Error('Không tìm thấy kế hoạch mua sắm'), { statusCode: 404 });
      if (!['Đang lập', 'Từ chối'].includes(plan.status)) {
        throw Object.assign(new Error('Chỉ được lưu trữ kế hoạch đang lập hoặc đã bị từ chối.'), { statusCode: 400 });
      }
      plan.archivedAt = new Date();
      plan.archivedBy = req.user.username;
      plan.archiveReason = String(req.query.reason || 'Lưu trữ hồ sơ');
      await plan.save({ session });
      await ProcurementRequest.updateMany(
        { _id: { $in: plan.sourceProcurements }, procurementPlanId: plan._id, status: 'Đã lập kế hoạch' },
        { $unset: { procurementPlanId: 1 } },
        { session },
      );
      archivedPlan = plan;
      await audit({
        action: 'LƯU TRỮ',
        entity: 'Kế hoạch mua sắm',
        entityId: plan._id.toString(),
        user: req.user.username,
        details: `Lưu trữ kế hoạch mua sắm: ${plan.title}`,
      });
    });
    res.json({ message: 'Đã chuyển kế hoạch mua sắm vào kho lưu trữ' });
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
    next(error);
  }
});

export default router;
