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
import { parseNonFutureWorkflowDate } from '../helpers/workflowDates.js';
import { addRetentionYears, getEffectiveNoticeDeadline, isPastDeadline } from '../helpers/procurementNotice.js';
import { concurrentWriteMessage, snapshotVersionFilter } from '../helpers/optimisticWrite.js';
import { assertOwnedAttachmentPaths } from '../helpers/attachmentOwnership.js';
import { withTransactionalAudit } from '../helpers/transactionalAudit.js';

const router = Router();

const requestError = (statusCode, message) => Object.assign(new Error(message), {
  statusCode,
  expose: true,
});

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
    await assertOwnedAttachmentPaths(req.user, [req.body.attachment], {
      requireHcthUpload: true,
    });
    const existing = await ProcurementNotice.findOne({ targetYear: req.body.targetYear });
    if (existing?.archivedAt && existing.status === 'Nháp') {
      const deadlines = getAnnualProcurementDeadlines(req.body.targetYear);
      const restored = await withTransactionalAudit(async ({ session, audit }) => {
        const document = await ProcurementNotice.findOneAndUpdate(
          {
            _id: existing._id,
            status: 'Nháp',
            archivedAt: existing.archivedAt,
            ...snapshotVersionFilter(existing),
          },
          {
            $set: {
              title: req.body.title,
              content: req.body.content,
              attachment: req.body.attachment,
              noticeDeadline: deadlines.noticeDeadline,
              requestDeadline: deadlines.requestDeadline,
              planDeadline: deadlines.planDeadline,
              createdBy: req.user.username,
            },
            $unset: { archivedAt: 1, archivedBy: 1, archiveReason: 1 },
          },
          { returnDocument: 'after', runValidators: true, session },
        );
        if (!document) throw requestError(409, concurrentWriteMessage('Thông báo nhu cầu'));
        await audit({
          action: 'KHÔI PHỤC',
          entity: 'Thông báo nhu cầu mua sắm',
          entityId: document._id.toString(),
          user: req.user.username,
          details: `Khôi phục dự thảo thông báo năm ${document.targetYear}`,
        });
        return document;
      });
      return res.json(restored);
    }
    if (existing) {
      return res.status(409).json({ message: `Đã có thông báo nhu cầu cho năm ${req.body.targetYear}.` });
    }
    const deadlines = getAnnualProcurementDeadlines(req.body.targetYear);
    const createdAt = new Date();
    const notice = await withTransactionalAudit(async ({ session, audit }) => {
      const [document] = await ProcurementNotice.create([{
        targetYear: req.body.targetYear,
        title: req.body.title,
        content: req.body.content,
        attachment: req.body.attachment,
        status: 'Nháp',
        ...deadlines,
        retentionUntil: addRetentionYears(createdAt, 10),
        createdBy: req.user.username,
      }], { session });
      await audit({
        action: 'TẠO MỚI',
        entity: 'Thông báo nhu cầu mua sắm',
        entityId: document._id.toString(),
        user: req.user.username,
        details: `Tạo dự thảo thông báo nhu cầu năm ${document.targetYear}`,
      });
      return document;
    });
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
    await assertOwnedAttachmentPaths(req.user, [req.body.attachment], {
      allowExisting: [notice.attachment],
      requireHcthUpload: true,
    });
    const changes = {};
    for (const field of ['title', 'content', 'attachment']) {
      if (req.body[field] !== undefined) changes[field] = req.body[field];
    }
    const updated = await withTransactionalAudit(async ({ session, audit }) => {
      const document = await ProcurementNotice.findOneAndUpdate(
        {
          _id: notice._id,
          archivedAt: null,
          status: 'Nháp',
          ...snapshotVersionFilter(notice),
        },
        { $set: changes },
        { returnDocument: 'after', runValidators: true, session },
      );
      if (!document) throw requestError(409, concurrentWriteMessage('Thông báo nhu cầu'));
      await audit({
        action: 'ĐIỀU CHỈNH',
        entity: 'Thông báo nhu cầu mua sắm',
        entityId: document._id.toString(),
        user: req.user.username,
        details: `Điều chỉnh dự thảo thông báo năm ${document.targetYear}`,
      });
      return document;
    });
    res.json(updated);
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
    const documentIssueDate = parseNonFutureWorkflowDate(req.body.issueDate, 'Ngày ban hành', now);
    const deadlines = getAnnualProcurementDeadlines(notice.targetYear);
    const isLate = isPastDeadline(now, deadlines.noticeDeadline)
      || isPastDeadline(documentIssueDate, deadlines.noticeDeadline);
    if (isLate && !String(req.body.lateReason || '').trim()) {
      return res.status(400).json({ message: 'Ban hành từ ngày 15/01 trở đi phải ghi rõ lý do chậm.' });
    }

    const issued = await withTransactionalAudit(async ({ session, audit }) => {
      const document = await ProcurementNotice.findOneAndUpdate(
        {
          _id: notice._id,
          archivedAt: null,
          status: 'Nháp',
          ...snapshotVersionFilter(notice),
        },
        {
          $set: {
            status: 'Đã ban hành',
            ...deadlines,
            documentIssueDate,
            issuedAt: now,
            issuedBy: req.user.username,
            ...(isLate ? { lateReason: req.body.lateReason } : {}),
          },
          ...(!isLate ? { $unset: { lateReason: 1 } } : {}),
        },
        { returnDocument: 'after', runValidators: true, session },
      );
      if (!document) throw requestError(409, concurrentWriteMessage('Thông báo nhu cầu'));
      await audit({
        action: isLate ? 'BAN HÀNH MUỘN' : 'BAN HÀNH',
        entity: 'Thông báo nhu cầu mua sắm',
        entityId: document._id.toString(),
        user: req.user.username,
        details: `Ban hành thông báo nhu cầu năm ${document.targetYear}${isLate ? `; lý do: ${req.body.lateReason}` : ''}`,
      });
      return document;
    });
    res.json(issued);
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
    await assertOwnedAttachmentPaths(req.user, [req.body.attachment], {
      requireHcthUpload: true,
    });
    const extension = {
      deadline,
      reason: req.body.reason,
      attachment: req.body.attachment,
      extendedBy: req.user.username,
      extendedAt: new Date(),
    };
    const extensionPath = req.body.type === 'REQUEST' ? 'requestExtension' : 'planExtension';
    const extended = await withTransactionalAudit(async ({ session, audit }) => {
      const document = await ProcurementNotice.findOneAndUpdate(
        {
          _id: notice._id,
          archivedAt: null,
          status: 'Đã ban hành',
          ...snapshotVersionFilter(notice),
        },
        { $set: { [extensionPath]: extension } },
        { returnDocument: 'after', runValidators: true, session },
      );
      if (!document) throw requestError(409, concurrentWriteMessage('Thông báo nhu cầu'));
      await audit({
        action: 'GIA HẠN',
        entity: 'Thông báo nhu cầu mua sắm',
        entityId: document._id.toString(),
        user: req.user.username,
        details: `Gia hạn ${req.body.type} đến ${deadline.toISOString()}; lý do: ${req.body.reason}`,
      });
      return document;
    });
    res.json(extended);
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
    const archived = await withTransactionalAudit(async ({ session, audit }) => {
      const document = await ProcurementNotice.findOneAndUpdate(
        {
          _id: notice._id,
          archivedAt: null,
          status: notice.status,
          ...snapshotVersionFilter(notice),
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
      if (!document) throw requestError(409, concurrentWriteMessage('Thông báo nhu cầu'));
      await audit({
        action: 'LƯU TRỮ',
        entity: 'Thông báo nhu cầu mua sắm',
        entityId: document._id.toString(),
        user: req.user.username,
        details: `Lưu trữ thông báo năm ${document.targetYear}`,
      });
      return document;
    });
    res.json({ message: 'Đã chuyển thông báo nhu cầu vào kho lưu trữ.' });
  } catch (error) {
    next(error);
  }
});

export default router;
