import { Router } from 'express';
import ProcurementNotice from '../models/ProcurementNotice.js';
import { authMiddleware } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import {
  createProcurementNoticeSchema,
  editProcurementNoticeSchema,
  extendProcurementNoticeSchema,
  issueProcurementNoticeSchema,
} from '../helpers/schemas.js';
import { isApprover, isHcth, requireHcth } from '../helpers/accessControl.js';
import { getAnnualProcurementDeadlines } from '../helpers/procurementTimeline.js';
import { addRetentionYears, getEffectiveNoticeDeadline, isPastDeadline } from '../helpers/procurementNotice.js';
import logAudit from '../helpers/logAudit.js';

const router = Router();

router.get('/', authMiddleware, async (req, res, next) => {
  try {
    const query = { archivedAt: null };
    if (!isHcth(req.user) && !isApprover(req.user)) query.status = 'Đã ban hành';
    const notices = await ProcurementNotice.find(query).sort({ targetYear: -1 });
    res.json(notices);
  } catch (error) {
    next(error);
  }
});

router.post('/', authMiddleware, requireHcth, validateBody(createProcurementNoticeSchema), async (req, res, next) => {
  try {
    const existing = await ProcurementNotice.findOne({ targetYear: req.body.targetYear });
    if (existing?.archivedAt && existing.status === 'Nháp') {
      const deadlines = getAnnualProcurementDeadlines(req.body.targetYear);
      existing.title = req.body.title;
      existing.content = req.body.content;
      existing.attachment = req.body.attachment;
      existing.noticeDeadline = deadlines.noticeDeadline;
      existing.requestDeadline = deadlines.requestDeadline;
      existing.planDeadline = deadlines.planDeadline;
      existing.archivedAt = undefined;
      existing.archivedBy = undefined;
      existing.archiveReason = undefined;
      existing.createdBy = req.user.username;
      await existing.save();
      await logAudit('KHÔI PHỤC', 'Thông báo nhu cầu mua sắm', existing._id.toString(), req.user.username, `Khôi phục dự thảo thông báo năm ${existing.targetYear}`);
      return res.json(existing);
    }
    if (existing) {
      return res.status(409).json({ message: `Đã có thông báo nhu cầu cho năm ${req.body.targetYear}.` });
    }
    const deadlines = getAnnualProcurementDeadlines(req.body.targetYear);
    const createdAt = new Date();
    const notice = await ProcurementNotice.create({
      targetYear: req.body.targetYear,
      title: req.body.title,
      content: req.body.content,
      attachment: req.body.attachment,
      status: 'Nháp',
      ...deadlines,
      retentionUntil: addRetentionYears(createdAt, 10),
      createdBy: req.user.username,
    });
    await logAudit('TẠO MỚI', 'Thông báo nhu cầu mua sắm', notice._id.toString(), req.user.username, `Tạo dự thảo thông báo nhu cầu năm ${notice.targetYear}`);
    res.status(201).json(notice);
  } catch (error) {
    next(error);
  }
});

router.patch('/:id', authMiddleware, requireHcth, validateBody(editProcurementNoticeSchema), async (req, res, next) => {
  try {
    const notice = await ProcurementNotice.findOne({ _id: req.params.id, archivedAt: null });
    if (!notice) return res.status(404).json({ message: 'Không tìm thấy thông báo nhu cầu.' });
    if (notice.status !== 'Nháp') {
      return res.status(400).json({ message: 'Chỉ được sửa thông báo khi còn ở trạng thái nháp.' });
    }
    for (const field of ['title', 'content', 'attachment']) {
      if (req.body[field] !== undefined) notice[field] = req.body[field];
    }
    await notice.save();
    await logAudit('ĐIỀU CHỈNH', 'Thông báo nhu cầu mua sắm', notice._id.toString(), req.user.username, `Điều chỉnh dự thảo thông báo năm ${notice.targetYear}`);
    res.json(notice);
  } catch (error) {
    next(error);
  }
});

router.put('/:id/issue', authMiddleware, requireHcth, validateBody(issueProcurementNoticeSchema), async (req, res, next) => {
  try {
    const notice = await ProcurementNotice.findOne({ _id: req.params.id, archivedAt: null });
    if (!notice) return res.status(404).json({ message: 'Không tìm thấy thông báo nhu cầu.' });
    if (notice.status !== 'Nháp') {
      return res.status(400).json({ message: 'Thông báo đã được ban hành trước đó.' });
    }
    const now = new Date();
    const documentIssueDate = new Date(req.body.issueDate);
    if (documentIssueDate.getTime() > now.getTime() + 5 * 60 * 1000) {
      return res.status(400).json({ message: 'Ngày ban hành không được ở tương lai.' });
    }
    const isLate = isPastDeadline(now, notice.noticeDeadline)
      || isPastDeadline(documentIssueDate, notice.noticeDeadline);
    if (isLate && !String(req.body.lateReason || '').trim()) {
      return res.status(400).json({ message: 'Ban hành sau 15/01 phải ghi rõ lý do chậm.' });
    }

    notice.status = 'Đã ban hành';
    notice.documentIssueDate = documentIssueDate;
    notice.issuedAt = now;
    notice.issuedBy = req.user.username;
    notice.lateReason = isLate ? req.body.lateReason : undefined;
    await notice.save();
    await logAudit(
      isLate ? 'BAN HÀNH MUỘN' : 'BAN HÀNH',
      'Thông báo nhu cầu mua sắm',
      notice._id.toString(),
      req.user.username,
      `Ban hành thông báo nhu cầu năm ${notice.targetYear}${isLate ? `; lý do: ${req.body.lateReason}` : ''}`,
    );
    res.json(notice);
  } catch (error) {
    next(error);
  }
});

router.patch('/:id/extension', authMiddleware, requireHcth, validateBody(extendProcurementNoticeSchema), async (req, res, next) => {
  try {
    const notice = await ProcurementNotice.findOne({ _id: req.params.id, archivedAt: null });
    if (!notice) return res.status(404).json({ message: 'Không tìm thấy thông báo nhu cầu.' });
    if (notice.status !== 'Đã ban hành') {
      return res.status(400).json({ message: 'Chỉ được gia hạn thông báo đã ban hành.' });
    }
    const deadline = new Date(req.body.deadline);
    const currentEffective = getEffectiveNoticeDeadline(notice, req.body.type);
    if (deadline.getTime() <= currentEffective.getTime()) {
      return res.status(400).json({ message: 'Hạn gia hạn mới phải muộn hơn hạn đang có hiệu lực.' });
    }
    if (deadline.getTime() <= Date.now()) {
      return res.status(400).json({ message: 'Hạn gia hạn mới phải ở tương lai.' });
    }
    const extension = {
      deadline,
      reason: req.body.reason,
      attachment: req.body.attachment,
      extendedBy: req.user.username,
      extendedAt: new Date(),
    };
    if (req.body.type === 'REQUEST') notice.requestExtension = extension;
    else notice.planExtension = extension;
    await notice.save();
    await logAudit('GIA HẠN', 'Thông báo nhu cầu mua sắm', notice._id.toString(), req.user.username, `Gia hạn ${req.body.type} đến ${deadline.toISOString()}; lý do: ${req.body.reason}`);
    res.json(notice);
  } catch (error) {
    next(error);
  }
});

router.delete('/:id', authMiddleware, requireHcth, async (req, res, next) => {
  try {
    const notice = await ProcurementNotice.findOne({ _id: req.params.id, archivedAt: null });
    if (!notice) return res.status(404).json({ message: 'Không tìm thấy thông báo nhu cầu.' });
    if (notice.status === 'Đã ban hành') {
      const effectiveEnd = Math.max(
        getEffectiveNoticeDeadline(notice, 'REQUEST').getTime(),
        getEffectiveNoticeDeadline(notice, 'PLAN').getTime(),
      );
      if (Date.now() <= effectiveEnd) {
        return res.status(400).json({ message: 'Không được lưu trữ thông báo vẫn còn trong kỳ tiếp nhận/lập kế hoạch.' });
      }
    }
    notice.archivedAt = new Date();
    notice.archivedBy = req.user.username;
    notice.archiveReason = String(req.query.reason || 'Lưu trữ hồ sơ');
    await notice.save();
    await logAudit('LƯU TRỮ', 'Thông báo nhu cầu mua sắm', notice._id.toString(), req.user.username, `Lưu trữ thông báo năm ${notice.targetYear}`);
    res.json({ message: 'Đã chuyển thông báo nhu cầu vào kho lưu trữ.' });
  } catch (error) {
    next(error);
  }
});

export default router;
