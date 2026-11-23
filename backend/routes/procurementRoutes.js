import { Router } from 'express';
import ProcurementRequest from '../models/ProcurementRequest.js';
import ProcurementPlan from '../models/ProcurementPlan.js';
import Equipment from '../models/Equipment.js';
import ProcurementNotice from '../models/ProcurementNotice.js';
import { authMiddleware } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import {
  createProcurementSchema,
  importProcurementSchema,
  reviseRejectedProcurementSchema,
  updateProcurementSchema,
} from '../helpers/schemas.js';
import { canAccessDepartment, departmentScopedQuery, forbid, isHcth, requireHcth } from '../helpers/accessControl.js';
import { canApproveWorkflow } from '../helpers/workflowApproval.js';
import { generateSequentialCode } from '../helpers/codeGenerator.js';
import { withTransactionalAudit } from '../helpers/transactionalAudit.js';
import { getAnnualProcurementDeadlines, isAnnualProcurement, normalizeProcurementYear } from '../helpers/procurementTimeline.js';
import { getEffectiveNoticeDeadline, isPastDeadline } from '../helpers/procurementNotice.js';
import { parseNonFutureWorkflowDate, parseWarrantyDate } from '../helpers/workflowDates.js';
import { assertOwnedAttachmentPaths } from '../helpers/attachmentOwnership.js';
import { CONTRACT_REQUIRED_MESSAGE, CONTRACT_THRESHOLD, missingProcurementContract } from '../helpers/procurementContract.js';

const router = Router();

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

function normalizeSupplier(value) {
  return String(value || '').trim().toLocaleLowerCase('vi-VN');
}

function addYears(dateValue, years) {
  const date = new Date(dateValue);
  date.setFullYear(date.getFullYear() + years);
  return date;
}

function validateCommercialDocuments(procurement, body) {
  const selectedSupplier = normalizeSupplier(body.selectedSupplier);
  if (!selectedSupplier) return 'Cần ghi rõ nhà cung cấp được lựa chọn.';

  if (procurement.estimatedCost < CONTRACT_THRESHOLD) {
    const quotations = body.quotations || [];
    const suppliers = new Set(quotations.map((quote) => normalizeSupplier(quote.supplier)));
    if (quotations.length < 3 || suppliers.size < 3) {
      return 'Phiếu dưới 20 triệu cần tối thiểu 03 báo giá của 03 nhà cung cấp khác nhau.';
    }
    if (quotations.some((quote) => !String(quote.attachment || '').trim())) {
      return 'Mỗi báo giá phải có tệp chứng từ đính kèm.';
    }
    if (!suppliers.has(selectedSupplier)) {
      return 'Nhà cung cấp được chọn phải nằm trong danh sách báo giá.';
    }
  } else if (missingProcurementContract(procurement, body)) {
    return CONTRACT_REQUIRED_MESSAGE;
  }

  return null;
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
    const query = { ...departmentScopedQuery(req.user), archivedAt: null };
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
      retentionUntil: addYears(requestedDate, 5),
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

router.put('/:id', authMiddleware, validateBody(updateProcurementSchema), async (req, res, next) => {
  try {
    const existing = await ProcurementRequest.findOne({ _id: req.params.id, archivedAt: null });
    if (!existing) return res.status(404).json({ message: 'Không tìm thấy phiếu' });
    if (!canAccessDepartment(req.user, existing.department)) return forbid(res);
    const supplementContract = isHcth(req.user)
      && existing.status === 'Đã lập kế hoạch' && req.body.status === existing.status
      && missingProcurementContract(existing);
    if (!supplementContract && !canTransition(req.user, existing.status, req.body.status)) {
      return forbid(res, `Không được chuyển trạng thái từ "${existing.status}" sang "${req.body.status}".`);
    }

    const update = { status: req.body.status };
    if (supplementContract) {
      for (const field of ['contractNumber', 'contractAttachment']) {
        if (existing[field]?.trim() && req.body[field] !== undefined && req.body[field] !== existing[field]) {
          return res.status(409).json({ message: 'Chỉ được bổ sung phần hợp đồng còn thiếu.' });
        }
        update[field] = existing[field]?.trim() || req.body[field];
      }
      if (missingProcurementContract(existing, update)) return res.status(400).json({ message: CONTRACT_REQUIRED_MESSAGE });
      await assertOwnedAttachmentPaths(req.user, [update.contractAttachment], {
        requireHcthUpload: true, allowExisting: [existing.contractAttachment],
      });
      update.requiresContract = true;
    } else if (isHcth(req.user) && req.body.status === 'Đã lập kế hoạch') {
      const documentError = validateCommercialDocuments(existing, req.body);
      if (documentError) return res.status(400).json({ message: documentError });
      await assertOwnedAttachmentPaths(req.user, [
        ...(req.body.quotations || []).map((quotation) => quotation.attachment),
        req.body.contractAttachment,
      ], { requireHcthUpload: true });

      update.hcthOpinion = req.body.hcthOpinion;
      update.quotations = req.body.quotations || [];
      update.selectedSupplier = req.body.selectedSupplier;
      update.contractNumber = req.body.contractNumber;
      update.contractAttachment = req.body.contractAttachment;
      update.requiresContract = existing.estimatedCost >= CONTRACT_THRESHOLD;
      update.reviewedBy = req.user.username;
      update.reviewedDate = new Date();
      update.dueDate = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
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
        if (missingProcurementContract(existing)) return res.status(400).json({ message: CONTRACT_REQUIRED_MESSAGE });
        update.approvedBy = req.user.username;
        update.approvedDate = new Date();
      }
    }

    const procurement = await withTransactionalAudit(async ({ session, audit }) => {
      if (supplementContract && existing.procurementPlanId) {
        // Write the plan in this transaction to serialize with its submission.
        const editable = await ProcurementPlan.updateOne({
          _id: existing.procurementPlanId, sourceProcurements: existing._id,
          status: { $in: ['Đang lập', 'Từ chối'] }, archivedAt: null,
        }, { $inc: { __v: 1 } }, { session });
        if (!editable.matchedCount) throw requestError(409, 'Chỉ bổ sung hợp đồng khi kế hoạch đang lập hoặc đã được trả lại.');
      }
      if (['DIRECTOR', 'DEPUTY_DIRECTOR'].includes(req.user.role)
        && ['TGĐ phê duyệt', 'Từ chối'].includes(req.body.status)
        && !(await canApproveWorkflow(req.user, 'PROCUREMENT', { session }))) {
        throw requestError(403, 'Phó Tổng giám đốc chưa có ủy quyền mua sắm còn hiệu lực.');
      }
      const document = await ProcurementRequest.findOneAndUpdate(
        {
          _id: existing._id, status: existing.status, archivedAt: null,
          ...(supplementContract ? {
            procurementPlanId: existing.procurementPlanId ?? null,
            contractNumber: existing.contractNumber ?? null,
            contractAttachment: existing.contractAttachment ?? null,
          } : {}),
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
        details: supplementContract ? 'HCTH bổ sung chứng từ hợp đồng cho phiếu đã lập kế hoạch.'
          : `Cập nhật trạng thái phiếu mua sắm: ${document.status}${update.rejectionReason ? `; lý do: ${update.rejectionReason}` : ''}`,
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

        const equipmentPayloads = [];
        for (const item of current.items) {
          const itemAcceptance = acceptanceByItem.get(String(item._id));
          for (let unitIndex = 0; unitIndex < item.quantity; unitIndex += 1) {
            const code = await generateSequentialCode({
              key: 'equipment',
              prefix: 'TB-MUA',
              model: Equipment,
              session,
            });
            equipmentPayloads.push({
              code,
              name: item.name,
              specs: item.specs || `Theo phiếu ĐNMS ${current._id.toString().slice(-6)}`,
              department: current.department,
              status: 'Tốt',
              condition: 100,
              purchaseYear: handoverDate.getFullYear(),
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
