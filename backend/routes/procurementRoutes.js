import { Router } from 'express';
import { registerDepartmentConfirmation } from './departmentConfirmation.js';
import ProcurementRequest from '../models/ProcurementRequest.js';
import Equipment from '../models/Equipment.js';
import { registerAdditionsFor2026 } from '../helpers/importConditionDrafts.js';
import ProcurementNotice from '../models/ProcurementNotice.js';
import { authMiddleware } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import {
  createProcurementSchema,
  importProcurementSchema,
  procurementCommercialSchema,
  procurementContractDecisionSchema,
  reviseRejectedProcurementSchema,
  updateProcurementSchema,
} from '../helpers/schemas.js';
import { canAccessDepartment, departmentScopedQuery, forbid, isHcth, requireHcth } from '../helpers/accessControl.js';
import { canApproveWorkflow } from '../helpers/workflowApproval.js';
import { allocateDepartmentEquipmentBatch } from '../helpers/equipmentCodes.js';
import { withTransactionalAudit } from '../helpers/transactionalAudit.js';
import { getAnnualProcurementDeadlines, isAnnualProcurement, normalizeProcurementYear } from '../helpers/procurementTimeline.js';
import { addRetentionYears, getEffectiveNoticeDeadline, isPastDeadline } from '../helpers/procurementNotice.js';
import { assertBusinessDayOrder, parseNonFutureWorkflowDate, parseWarrantyDate } from '../helpers/workflowDates.js';
import { assertOwnedAttachmentPaths } from '../helpers/attachmentOwnership.js';
import { CONTRACT_REQUIRED_MESSAGE, CONTRACT_THRESHOLD, missingProcurementContract, normalizeSupplier, requiresProcurementContract } from '../helpers/procurementContract.js';

const router = Router();
registerDepartmentConfirmation(router, ProcurementRequest, 'Phiếu mua sắm');

const requestError = (statusCode, message) => Object.assign(new Error(message), {
  statusCode,
  expose: true,
});

const PROCUREMENT_TRANSITIONS = {
  HCTH: {
    'Chờ duyệt': ['Đã lập kế hoạch'],
    'TGĐ phê duyệt': ['Đang thực hiện'],
    'Đang thực hiện': ['Hoàn tất'],
  },
  DIRECTOR: {
    'Đã lập kế hoạch': ['TGĐ phê duyệt', 'Từ chối'],
  },
  DEPUTY_DIRECTOR: {
    'Đã lập kế hoạch': ['TGĐ phê duyệt', 'Từ chối'],
  },
};

function roleForWorkflow(user) {
  return isHcth(user) ? 'HCTH' : user?.role;
}

function canTransition(user, from, to) {
  return PROCUREMENT_TRANSITIONS[roleForWorkflow(user)]?.[from]?.includes(to) || false;
}

function calculateTotal(items) {
  return items.reduce((sum, item) => sum + Number(item.quantity) * Number(item.estimatedPrice), 0);
}

function validateCommercialDocuments(procurement, body) {
  const selectedSupplier = normalizeSupplier(body.selectedSupplier);
  if (!selectedSupplier) return 'Cần ghi rõ nhà cung cấp được lựa chọn.';

  if (procurement.estimatedCost < CONTRACT_THRESHOLD) {
    const quotations = body.quotations || [];
    const suppliers = new Set(quotations.map((quote) => normalizeSupplier(quote.supplier)));
    if (quotations.length < 3 || suppliers.size !== quotations.length) {
      return 'Phiếu dưới 20 triệu cần tối thiểu 03 báo giá của 03 nhà cung cấp khác nhau.';
    }
    if (quotations.some((quote) => !String(quote.attachment || '').trim())) {
      return 'Mỗi báo giá phải có tệp chứng từ đính kèm.';
    }
    if (new Set(quotations.map((quote) => quote.attachment.trim())).size !== quotations.length) {
      return 'Mỗi báo giá phải có tệp riêng của nhà cung cấp.';
    }
    if (!suppliers.has(selectedSupplier)) {
      return 'Nhà cung cấp được chọn phải nằm trong danh sách báo giá.';
    }
  }
  return missingProcurementContract(procurement, body) ? CONTRACT_REQUIRED_MESSAGE : null;
}

function validateItemAcceptances(procurement, itemAcceptances) {
  const provided = new Map();
  const serialNumbers = new Set();
  for (const acceptance of itemAcceptances) {
    const id = String(acceptance.itemId);
    if (provided.has(id)) return 'Danh sách nghiệm thu có dòng hàng bị lặp.';
    provided.set(id, acceptance);
    for (const serialNumber of acceptance.serialNumbers || []) {
      const normalizedSerial = String(serialNumber).trim().toLocaleLowerCase('vi-VN');
      if (serialNumbers.has(normalizedSerial)) return `Số serial "${serialNumber}" bị lặp trong biên bản nghiệm thu.`;
      serialNumbers.add(normalizedSerial);
    }
  }

  if (provided.size !== procurement.items.length) {
    return 'Phải nghiệm thu đầy đủ từng dòng hàng của phiếu mua sắm.';
  }

  for (const item of procurement.items) {
    const acceptance = provided.get(String(item._id));
    if (!acceptance) return `Thiếu kết quả nghiệm thu cho hàng hóa "${item.name}".`;
    if (acceptance.acceptedQuantity !== item.quantity) {
      return `Số lượng nghiệm thu của "${item.name}" phải bằng ${item.quantity}.`;
    }
    if (acceptance.serialNumbers?.length && acceptance.serialNumbers.length !== acceptance.acceptedQuantity) {
      return `Số serial của "${item.name}" phải khớp số lượng nghiệm thu.`;
    }
  }
  return null;
}

router.get('/', authMiddleware, async (req, res, next) => {
  try {
    const query = { ...departmentScopedQuery(req.user, 'PROCUREMENT'), archivedAt: null };
    const procurements = await ProcurementRequest.find(query).sort({ createdAt: -1 });
    res.json(procurements);
  } catch (error) {
    next(error);
  }
});

router.post('/', authMiddleware, validateBody(createProcurementSchema), async (req, res, next) => {
  try {
    const procurementType = req.body.procurementType || 'Đột xuất';
    const targetYear = normalizeProcurementYear(req.body.targetYear);
    const annualDeadlines = getAnnualProcurementDeadlines(targetYear);
    const { estimatedCost: ignoredClientTotal, lateReason, ...payload } = req.body;
    const estimatedCost = calculateTotal(payload.items);
    const requestedDate = new Date();
    let procurementNotice;
    let submissionDeadline = annualDeadlines.requestDeadline;
    let lateSubmission;
    if (isAnnualProcurement(procurementType)) {
      const noticeQuery = {
        targetYear,
        status: 'Đã ban hành',
      };
      if (!isHcth(req.user)) noticeQuery.archivedAt = null;
      procurementNotice = await ProcurementNotice.findOne(noticeQuery);
      if (!procurementNotice) {
        return res.status(400).json({ message: `Chưa có thông báo nhu cầu mua sắm năm ${targetYear} đang có hiệu lực.` });
      }
      submissionDeadline = getEffectiveNoticeDeadline(procurementNotice, 'REQUEST');
      if (isPastDeadline(requestedDate, submissionDeadline)) {
        if (!isHcth(req.user)) {
          return res.status(400).json({
            message: 'Đã hết hạn tiếp nhận nhu cầu. HCTH phải ban hành gia hạn chính thức trước khi đơn vị gửi phiếu.',
          });
        }
        if (!String(lateReason || '').trim()) {
          return res.status(400).json({ message: 'HCTH gửi nhu cầu sau hạn phải ghi rõ lý do chậm.' });
        }
        lateSubmission = {
          reason: lateReason,
          submittedBy: req.user.username,
          submittedAt: requestedDate,
          deadline: submissionDeadline,
        };
      }
    }
    await assertOwnedAttachmentPaths(req.user, [payload.attachment], {
      requiredDepartment: req.user.department,
    });
    const procurementPayload = {
      ...payload,
      estimatedCost,
      procurementType,
      targetYear,
      submissionDeadline: isAnnualProcurement(procurementType) ? submissionDeadline : undefined,
      procurementNoticeId: procurementNotice?._id,
      department: req.user.department,
      requestedBy: req.user.username,
      requestedDate,
      retentionUntil: addRetentionYears(requestedDate, 5),
      lateSubmission,
      status: 'Chờ duyệt',
    };
    const procurement = await withTransactionalAudit(async ({ session, audit }) => {
      const [document] = await ProcurementRequest.create([procurementPayload], { session });
      await audit({
        action: lateSubmission ? 'TẠO MUỘN' : 'TẠO MỚI',
        entity: 'Phiếu mua sắm',
        entityId: document._id.toString(),
        user: req.user.username,
        details: `Lập phiếu mua sắm mới: ${document.title}; tổng do hệ thống tính: ${estimatedCost}${lateSubmission ? `; lý do muộn: ${lateSubmission.reason}` : ''}`,
      });
      return document;
    });
    res.status(201).json(procurement);
  } catch (error) {
    next(error);
  }
});

function commercialReadinessError(procurement) {
  if (!procurement.commercialSubmittedAt) return 'HCTH cần xác nhận hồ sơ lựa chọn nhà cung cấp sau khi kế hoạch được duyệt.';
  const documentError = validateCommercialDocuments(procurement, procurement);
  if (documentError) return documentError;
  if (requiresProcurementContract(procurement) && !(procurement.contractApprovedAt && procurement.contractApprovedBy)) {
    return 'Hợp đồng phải được Tổng giám đốc phê duyệt trước khi tiếp tục.';
  }
  return null;
}

async function readCommercialRequest(id, expectedRevision, session) {
  const procurement = await ProcurementRequest.findOne({ _id: id, archivedAt: null }).session(session);
  if (!procurement) throw requestError(404, 'Không tìm thấy phiếu mua sắm.');
  // In-flight historical requests can document missing evidence before their next transition.
  if (!['TGĐ phê duyệt', 'Đang thực hiện', 'Hoàn tất'].includes(procurement.status)) {
    throw requestError(409, 'Chỉ được xử lý hồ sơ nhà cung cấp sau khi lãnh đạo duyệt và trước khi nhập kho.');
  }
  if (procurement.commercialRevision !== expectedRevision) {
    throw requestError(409, 'Phiên bản hồ sơ đã thay đổi. Vui lòng tải lại.');
  }
  return procurement;
}

function currentContractReturned(procurement) {
  return procurement.contractReturns.at(-1)?.revision === procurement.commercialRevision;
}

router.post('/:id/commercial', authMiddleware, requireHcth, validateBody(procurementCommercialSchema), async (req, res, next) => {
  try {
    const result = await withTransactionalAudit(async ({ session, audit }) => {
      const procurement = await readCommercialRequest(req.params.id, req.body.expectedRevision, session);
      if (procurement.contractApprovedAt || (procurement.commercialSubmittedAt && !currentContractReturned(procurement)
        && !missingProcurementContract(procurement))) {
        throw requestError(409, 'Hồ sơ đã chốt. Chỉ được điều chỉnh hợp đồng khi Tổng giám đốc trả lại.');
      }
      const error = validateCommercialDocuments(procurement, req.body);
      if (error) throw requestError(400, error);
      const requiresContract = requiresProcurementContract(procurement, req.body);
      if (!requiresContract && (req.body.contractNumber || req.body.contractAttachment)) {
        throw requestError(400, 'Dự toán và tổng báo giá được chọn đều dưới 20 triệu đồng. Hãy chốt hồ sơ báo giá.');
      }
      const quotations = req.body.quotations ?? [];
      await assertOwnedAttachmentPaths(req.user, [req.body.contractAttachment, ...quotations.map((q) => q.attachment)], {
        session, requireHcthUpload: true, allowExisting: [procurement.contractAttachment, ...procurement.quotations.map((q) => q.attachment)],
      });
      if (!procurement.commercialSubmittedAt && (procurement.selectedSupplier || procurement.contractNumber
        || procurement.contractAttachment || procurement.quotations.length)) {
        procurement.legacyCommercial = {
          selectedSupplier: procurement.selectedSupplier, contractNumber: procurement.contractNumber,
          contractAttachment: procurement.contractAttachment, quotations: procurement.quotations.toObject(),
          preservedAt: new Date(),
        };
      }
      procurement.quotations = quotations;
      procurement.selectedSupplier = req.body.selectedSupplier;
      procurement.contractNumber = req.body.contractNumber;
      procurement.contractAttachment = req.body.contractAttachment;
      procurement.requiresContract = requiresContract;
      procurement.commercialRevision += 1;
      procurement.commercialSubmittedAt = new Date();
      procurement.commercialRecordedDuringExecution = procurement.status !== 'TGĐ phê duyệt';
      if (requiresContract) procurement.contractRetentionUntil = addRetentionYears(procurement.commercialSubmittedAt, 10);
      procurement.commercialSubmittedBy = req.user.username;
      await procurement.save({ session });
      await audit({
        entity: 'Phiếu mua sắm', entityId: String(procurement._id), user: req.user.username,
        action: requiresContract ? 'TRÌNH HỢP ĐỒNG' : 'CHỐT BÁO GIÁ',
        details: `Hồ sơ lần ${procurement.commercialRevision}; nhà cung cấp ${procurement.selectedSupplier}.`,
      });
      return procurement;
    });
    res.json(result);
  } catch (error) { next(error); }
});

router.post('/:id/contract-decision', authMiddleware, validateBody(procurementContractDecisionSchema), async (req, res, next) => {
  if (req.user.role !== 'DIRECTOR') return forbid(res, 'Chỉ Tổng giám đốc được duyệt hoặc trả lại hợp đồng.');
  try {
    const result = await withTransactionalAudit(async ({ session, audit }) => {
      if (!(await canApproveWorkflow(req.user, 'PROCUREMENT', { session }))) {
        throw requestError(403, 'Tài khoản không còn thẩm quyền Tổng giám đốc để xử lý hợp đồng.');
      }
      const procurement = await readCommercialRequest(req.params.id, req.body.expectedRevision, session);
      if (!requiresProcurementContract(procurement) || !procurement.commercialSubmittedAt
        || procurement.contractApprovedAt || currentContractReturned(procurement)) {
        throw requestError(409, 'Phiếu không có hợp đồng đang chờ Tổng giám đốc duyệt.');
      }
      const approved = req.body.decision === 'APPROVE';
      if (approved) {
        const error = validateCommercialDocuments(procurement, procurement);
        if (error) throw requestError(400, error);
        procurement.contractApprovedAt = new Date();
        procurement.contractApprovedBy = req.user.username;
        procurement.contractRetentionUntil = addRetentionYears(procurement.contractApprovedAt, 10);
      } else {
        procurement.contractReturns.push({
          revision: procurement.commercialRevision, selectedSupplier: procurement.selectedSupplier,
          contractNumber: procurement.contractNumber, contractAttachment: procurement.contractAttachment,
          quotations: procurement.quotations.toObject(),
          submittedBy: procurement.commercialSubmittedBy, submittedAt: procurement.commercialSubmittedAt,
          returnedBy: req.user.username, returnedAt: new Date(), reason: req.body.reason,
        });
      }
      await procurement.save({ session });
      await audit({
        entity: 'Phiếu mua sắm', entityId: String(procurement._id), user: req.user.username,
        action: approved ? 'DUYỆT HỢP ĐỒNG' : 'TRẢ LẠI HỢP ĐỒNG',
        details: `Hợp đồng ${procurement.contractNumber}, lần ${procurement.commercialRevision}.${approved ? '' : ' ' + req.body.reason}`,
      });
      return procurement;
    });
    res.json(result);
  } catch (error) { next(error); }
});

router.put('/:id', authMiddleware, validateBody(updateProcurementSchema), async (req, res, next) => {
  try {
    const existing = await ProcurementRequest.findOne({ _id: req.params.id, archivedAt: null });
    if (!existing) return res.status(404).json({ message: 'Không tìm thấy phiếu' });
    if (!canAccessDepartment(req.user, existing.department, 'PROCUREMENT')) return forbid(res);
    if (!canTransition(req.user, existing.status, req.body.status)) {
      return forbid(res, `Không được chuyển trạng thái từ "${existing.status}" sang "${req.body.status}".`);
    }

    const update = { status: req.body.status };
    if (isHcth(req.user) && req.body.status === 'Đã lập kế hoạch') {
      if (!req.body.hcthOpinion) return res.status(400).json({ message: 'Nhập ý kiến thẩm định nhu cầu của HCTH.' });
      update.hcthOpinion = req.body.hcthOpinion;
      update.requiresContract = existing.estimatedCost >= CONTRACT_THRESHOLD;
      update.reviewedBy = req.user.username;
      update.reviewedDate = new Date();
      update.dueDate = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
    }
    if (['Đang thực hiện', 'Hoàn tất'].includes(req.body.status)) {
      const readinessError = commercialReadinessError(existing);
      if (readinessError) throw requestError(400, readinessError);
      if (req.body.status === 'Đang thực hiện') update.executionStartedAt = new Date();
    }

    if (['DIRECTOR', 'DEPUTY_DIRECTOR'].includes(req.user.role)
      && ['TGĐ phê duyệt', 'Từ chối'].includes(req.body.status)) {
      if (isAnnualProcurement(existing.procurementType) || existing.procurementPlanId) {
        return res.status(400).json({ message: 'Phiếu định kỳ phải được phê duyệt thông qua kế hoạch mua sắm tổng hợp BM.HCTH.05.02.' });
      }
      if (req.body.status === 'Từ chối') {
        const rejectionReason = String(req.body.rejectionReason || '').trim();
        if (!rejectionReason) {
          return res.status(400).json({ message: 'Phải ghi rõ lý do và yêu cầu điều chỉnh khi từ chối phiếu mua sắm.' });
        }
        update.rejectionReason = rejectionReason;
        update.rejectedBy = req.user.username;
        update.rejectedDate = new Date();
      } else {
        update.approvedBy = req.user.username;
        update.approvedDate = new Date();
      }
    }

    const procurement = await withTransactionalAudit(async ({ session, audit }) => {
      if (['DIRECTOR', 'DEPUTY_DIRECTOR'].includes(req.user.role)
        && ['TGĐ phê duyệt', 'Từ chối'].includes(req.body.status)
        && !(await canApproveWorkflow(req.user, 'PROCUREMENT', { session }))) {
        throw requestError(403, 'Phó Tổng giám đốc chưa có ủy quyền mua sắm còn hiệu lực.');
      }
      const document = await ProcurementRequest.findOneAndUpdate(
        {
          _id: existing._id, status: existing.status, archivedAt: null,
          ...(['TGĐ phê duyệt', 'Từ chối'].includes(req.body.status) ? { procurementPlanId: null } : {}),
        },
        update,
        { returnDocument: 'after', runValidators: true, session },
      );
      if (!document) {
        throw requestError(409, 'Phiếu đã được cập nhật bởi thao tác khác. Vui lòng tải lại.');
      }
      await audit({
        action: req.body.status === 'Từ chối' ? 'TỪ CHỐI' : 'CẬP NHẬT',
        entity: 'Phiếu mua sắm',
        entityId: document._id.toString(),
        user: req.user.username,
        details: `Cập nhật trạng thái phiếu mua sắm: ${document.status}${update.rejectionReason ? `; lý do: ${update.rejectionReason}` : ''}`,
      });
      return document;
    });
    res.json(procurement);
  } catch (error) {
    next(error);
  }
});

router.patch('/:id/revise', authMiddleware, validateBody(reviseRejectedProcurementSchema), async (req, res, next) => {
  try {
    const existing = await ProcurementRequest.findOne({ _id: req.params.id, archivedAt: null });
    if (!existing) return res.status(404).json({ message: 'Không tìm thấy phiếu mua sắm' });
    if (existing.status !== 'Từ chối') {
      return res.status(400).json({ message: 'Chỉ được điều chỉnh phiếu đang ở trạng thái Từ chối.' });
    }
    if (isAnnualProcurement(existing.procurementType) || existing.procurementPlanId) {
      return res.status(400).json({ message: 'Phiếu thuộc kế hoạch tổng hợp phải được điều chỉnh qua BM.HCTH.05.02.' });
    }

    const isOwningDepartment = String(existing.department) === String(req.user.department);
    const isDepartmentOperator = ['USER', 'MANAGER', 'HCTH'].includes(req.user.role);
    if (!isOwningDepartment || !isDepartmentOperator) {
      return forbid(res, 'Chỉ đơn vị lập phiếu mới được điều chỉnh và gửi lại phiếu bị từ chối.');
    }
    await assertOwnedAttachmentPaths(req.user, [req.body.attachment], {
      allowExisting: [existing.attachment],
      requiredDepartment: existing.department,
    });

    const estimatedCost = calculateTotal(req.body.items);
    const resubmittedAt = new Date();
    const procurement = await withTransactionalAudit(async ({ session, audit }) => {
      const document = await ProcurementRequest.findOneAndUpdate(
        { _id: existing._id, status: 'Từ chối', archivedAt: null },
        {
          $set: {
            title: req.body.title,
            reason: req.body.reason,
            requesterName: req.body.requesterName,
            items: req.body.items,
            attachment: req.body.attachment || '',
            estimatedCost,
            status: 'Chờ duyệt',
            lastResubmittedBy: req.user.username,
            lastResubmittedAt: resubmittedAt,
          },
          $inc: { revisionCount: 1 },
          $unset: {
            departmentConfirmation: 1,
            hcthOpinion: 1,
            quotations: 1,
            selectedSupplier: 1,
            contractNumber: 1,
            contractAttachment: 1,
            requiresContract: 1,
            reviewedBy: 1,
            reviewedDate: 1,
            dueDate: 1,
            approvedBy: 1,
            approvedDate: 1,
          },
        },
        { returnDocument: 'after', runValidators: true, session },
      );
      if (!document) {
        throw requestError(409, 'Phiếu vừa thay đổi; vui lòng tải lại trước khi gửi.');
      }
      await audit({
        action: 'GỬI LẠI',
        entity: 'Phiếu mua sắm',
        entityId: document._id.toString(),
        user: req.user.username,
        details: `Điều chỉnh và gửi lại phiếu bị từ chối; lần ${document.revisionCount}; tổng dự toán do hệ thống tính: ${estimatedCost}`,
      });
      return document;
    });
    res.json(procurement);
  } catch (error) {
    next(error);
  }
});

router.delete('/:id', authMiddleware, requireHcth, async (req, res, next) => {
  try {
    const current = await ProcurementRequest.findOne({ _id: req.params.id, archivedAt: null });
    if (!current) return res.status(404).json({ message: 'Không tìm thấy phiếu mua sắm' });
    if (!['Chờ duyệt', 'Từ chối', 'Đã nhập kho'].includes(current.status)) {
      return res.status(400).json({ message: 'Không được lưu trữ phiếu đang nằm trong quy trình mua sắm.' });
    }
    if (current.procurementPlanId && current.status !== 'Đã nhập kho') {
      return res.status(400).json({ message: 'Phiếu đang thuộc kế hoạch tổng hợp; cần xử lý kế hoạch trước.' });
    }
    await withTransactionalAudit(async ({ session, audit }) => {
      const result = await ProcurementRequest.findOneAndUpdate(
        { _id: current._id, status: current.status, archivedAt: null },
        { archivedAt: new Date(), archivedBy: req.user.username, archiveReason: String(req.query.reason || 'Lưu trữ hồ sơ') },
        { returnDocument: 'after', session },
      );
      if (!result) throw requestError(409, 'Phiếu vừa thay đổi; vui lòng tải lại.');
      await audit({
        action: 'LƯU TRỮ',
        entity: 'Phiếu mua sắm',
        entityId: result._id.toString(),
        user: req.user.username,
        details: `Lưu trữ phiếu mua sắm: ${result.title}`,
      });
    });
    res.json({ message: 'Đã chuyển phiếu mua sắm vào kho lưu trữ' });
  } catch (error) {
    next(error);
  }
});

router.post('/:id/import', authMiddleware, requireHcth, validateBody(importProcurementSchema), async (req, res, next) => {
  try {
    const procurement = await ProcurementRequest.findOne({ _id: req.params.id, archivedAt: null });
    if (!procurement) return res.status(404).json({ message: 'Không tìm thấy phiếu' });
    if (procurement.status === 'Đã nhập kho') {
      return res.json({ message: 'Phiếu đã được nhập kho trước đó.', count: procurement.importedEquipmentIds.length, alreadyImported: true });
    }
    if (procurement.status !== 'Hoàn tất') return res.status(400).json({ message: 'Phiếu chưa hoàn tất' });
    const readinessError = commercialReadinessError(procurement);
    if (readinessError) throw requestError(400, readinessError);
    if (req.body.testResult !== 'Đạt') {
      return res.status(400).json({ message: 'Chỉ được nhập kho khi kết quả kiểm tra/chạy thử đạt yêu cầu.' });
    }
    if (normalizeSupplier(req.body.supplier) !== normalizeSupplier(procurement.selectedSupplier)) {
      return res.status(400).json({ message: 'Nhà cung cấp bàn giao không khớp nhà cung cấp đã được lựa chọn.' });
    }
    const acceptanceError = validateItemAcceptances(procurement, req.body.itemAcceptances);
    if (acceptanceError) return res.status(400).json({ message: acceptanceError });
    await assertOwnedAttachmentPaths(req.user, [req.body.handoverAttachment], {
      requireHcthUpload: true,
    });

    const handoverDate = parseNonFutureWorkflowDate(req.body.handoverDate, 'Ngày bàn giao');
    const warrantyUntil = parseWarrantyDate(req.body.warrantyUntil, handoverDate, req.body.warrantyMonths);
    const acceptanceByItem = new Map(req.body.itemAcceptances.map((item) => [String(item.itemId), item]));

    const inserted = await withTransactionalAudit(async ({ session, audit }) => {
        const current = await ProcurementRequest.findOne({
          _id: procurement._id,
          status: 'Hoàn tất',
          archivedAt: null,
        }).session(session);
        if (!current) {
          throw requestError(409, 'Phiếu đã thay đổi trạng thái; vui lòng tải lại trước khi nhập kho.');
        }

        assertBusinessDayOrder(handoverDate, current.approvedDate ?? current.requestedDate, 'Ngày bàn giao không được trước ngày duyệt mua sắm.');
        assertBusinessDayOrder(handoverDate, current.executionStartedAt, 'Ngày bàn giao không được trước ngày bắt đầu thực hiện mua sắm.');
        if (!current.commercialRecordedDuringExecution) {
          assertBusinessDayOrder(handoverDate, current.commercialSubmittedAt, 'Ngày bàn giao không được trước ngày chọn nhà cung cấp.');
          assertBusinessDayOrder(handoverDate, current.contractApprovedAt, 'Ngày bàn giao không được trước ngày TGĐ duyệt hợp đồng.');
        }
        const quantity = current.items.reduce((total, item) => total + item.quantity, 0);
        const { department, codes } = await allocateDepartmentEquipmentBatch(current.department, quantity, session);
        const observedOn = handoverDate.toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });
        const equipmentPayloads = [];
        for (const item of current.items) {
          const itemAcceptance = acceptanceByItem.get(String(item._id));
          for (let unitIndex = 0; unitIndex < item.quantity; unitIndex += 1) {
            const serial = itemAcceptance.serialNumbers?.[unitIndex];
            const values = { handoverOn: observedOn, conditionNote: itemAcceptance.condition, ...(serial ? { serial } : {}) };
            equipmentPayloads.push({
              code: codes[equipmentPayloads.length],
              name: item.name,
              specs: item.specs || `Theo phiếu ĐNMS ${current._id.toString().slice(-6)}`,
              department,
              status: 'Tốt',
              condition: 100,
              purchaseYear: null,
              assetProfile: {
                typeCode: itemAcceptance.typeCode || 'TB', revision: 1, values,
                changes: [{
                  recordedAt: new Date(), observedOn, source: `Nghiệm thu BM.HCTH.05.03 · ${current.title}`,
                  username: req.user.username, assessment: 'VERIFIED',
                  fields: Object.entries({ ...values, ...(itemAcceptance.typeCode ? { typeCode: itemAcceptance.typeCode } : {}) })
                    .map(([key, value]) => ({ key, before: '', after: value })),
                }, {
                  recordedAt: new Date(), observedOn, source: `Dự toán đề nghị mua sắm · ${current.title}`,
                  username: req.user.username, assessment: 'REPORTED',
                  fields: [{ key: 'price', before: '', after: String(item.estimatedPrice ?? '') },
                    ...(item.specs ? [{ key: 'specs', before: '', after: item.specs }] : [])],
                }],
              },
              price: item.estimatedPrice,
              supplier: req.body.supplier,
              supplierPhone: req.body.supplierPhone,
              accessories: req.body.accessories,
              warrantyMonths: req.body.warrantyMonths,
              warrantyUntil,
              custodianName: req.body.receiverName,
              procurementSource: { requestId: current._id, itemId: item._id, unitIndex },
              history: [{
                date: handoverDate,
                type: 'Nghiệm thu mới',
                description: [
                  `Nghiệm thu BM.HCTH.05.03 từ phiếu ${current.title}.`,
                  `Tình trạng: ${itemAcceptance.condition}.`,
                  itemAcceptance.serialNumbers?.[unitIndex] ? `Serial: ${itemAcceptance.serialNumbers[unitIndex]}.` : '',
                  `Bên giao: ${req.body.giverName} - ${req.body.giverPosition}.`,
                  `Bên nhận: ${req.body.receiverName} - ${req.body.receiverPosition}.`,
                  req.body.acceptanceNote,
                ].filter(Boolean).join(' '),
              }],
            });
          }
        }
        const created = await Equipment.insertMany(equipmentPayloads, { session, ordered: true });
        await registerAdditionsFor2026(created, session);
        current.status = 'Đã nhập kho';
        current.handover = {
          giverName: req.body.giverName,
          giverPosition: req.body.giverPosition,
          receiverName: req.body.receiverName,
          receiverPosition: req.body.receiverPosition,
          supplier: req.body.supplier,
          supplierPhone: req.body.supplierPhone,
          accessories: req.body.accessories,
          warrantyMonths: req.body.warrantyMonths,
          warrantyUntil,
          technicalCondition: req.body.technicalCondition,
          testResult: req.body.testResult,
          usageGuidanceConfirmed: true,
          receiverCommitmentConfirmed: true,
          acceptanceNote: req.body.acceptanceNote,
          handoverAttachment: req.body.handoverAttachment,
          itemAcceptances: req.body.itemAcceptances,
          handoverDate,
          createdBy: req.user.username,
          createdAt: new Date(),
        };
        current.importedEquipmentIds = created.map((equipment) => equipment._id);
        await current.save({ session });
        await audit({
          action: 'NHẬP KHO',
          entity: 'Phiếu mua sắm',
          entityId: procurement._id.toString(),
          user: req.user.username,
          details: `Nhập kho ${created.length} thiết bị có BM.HCTH.05.03: ${procurement.title}`,
        });
        return created;
    });

    res.json({ message: `Đã nghiệm thu và nhập kho ${inserted.length} thiết bị.`, count: inserted.length });
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
    if (error.code === 11000) {
      const imported = await ProcurementRequest.findById(req.params.id).select('status importedEquipmentIds').lean();
      if (imported?.status === 'Đã nhập kho') {
        return res.json({ message: 'Phiếu đã được nhập kho bởi thao tác khác.', count: imported.importedEquipmentIds?.length || 0, alreadyImported: true });
      }
    }
    next(error);
  }
});

export default router;
