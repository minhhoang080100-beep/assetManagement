import mongoose from 'mongoose';
import InventoryAudit from '../models/InventoryAudit.js';
import { isHcth, requireHcth } from '../helpers/accessControl.js';
import { inventoryAttribution, inventoryCounterWriteScope, inventoryReportResponse, lockInventoryActor } from '../helpers/inventoryAccess.js';
import { quantityCountReceipt, quantityError, quantityEvidence, quantityProgress, validateLedger } from '../helpers/inventoryQuantities.js';
import { inventoryRevisionFilter } from '../helpers/inventoryResults.js';
import { checkGroupedLedgerLinks } from '../helpers/inventoryProductGroups.js';
import { countQuantityLineSchema, editQuantityLineSchema, importQuantityLedgerSchema, inventoryRevisionSchema } from '../helpers/inventorySchemas.js';
import { withTransactionalAudit } from '../helpers/transactionalAudit.js';
import { authMiddleware } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';

function ledgerFields({ reference, name, unit, bookQuantity, mode, equipmentCodes, extraIds }) {
  return { reference, name, unit: unit || '', bookQuantity, mode, equipmentCodes, extraIds };
}

function sameMembers(a, b) {
  const keys = new Set(a.map(String));
  return keys.size === b.length && b.every(value => keys.has(String(value)));
}

function lineIndex(report, id) {
  const index = report.quantityLines.findIndex(line => String(line._id) === id);
  if (index === -1) throw quantityError(404, 'Không tìm thấy dòng đối chiếu trong biên bản.');
  return index;
}

function describeLine(line) {
  const book = line.bookQuantity ?? 'chưa có số';
  const method = line.mode === 'bulk' ? 'theo lô' : 'theo mã';
  const links = [...line.equipmentCodes, ...line.extraIds].join(', ');
  return `${line.reference} [${line._id}] · ${line.name} · theo sổ: ${book} ${line.unit || ''} · ${method}${links ? ' (' + links + ')' : ''}`;
}

function describeCount(line, evidence) {
  const { actualQuantity } = quantityProgress(line, evidence);
  return `thực kiểm: ${actualQuantity ?? 'chưa ghi'} (${quantityCountReceipt(line)})`;
}

function addLedgerLines(report, req) {
  const submitted = req.body.lines ?? [req.body];
  const added = submitted.map(row => ({ ...ledgerFields(row), _id: new mongoose.Types.ObjectId(), confirmed: false }));
  report.quantityLines.push(...added);
  validateLedger(report, added);
  return added.length === 1 ? 'Thêm dòng đối chiếu ' + describeLine(added[0])
    : `Nhập ${added.length} dòng đối chiếu sổ kỳ ${report.period}:\n${added.map(describeLine).join('\n')}`;
}

function editLedgerLine(report, req) {
  const index = lineIndex(report, req.params.lineId);
  const previous = report.quantityLines[index];
  const fields = ledgerFields(req.body);
  const sameCountBasis = fields.reference === previous.reference && fields.name === previous.name
    && fields.unit === (previous.unit || '') && fields.mode === previous.mode
    && sameMembers(previous.equipmentCodes, fields.equipmentCodes) && sameMembers(previous.extraIds, fields.extraIds);
  // Changing the identity, unit or membership changes what was counted.
  // A book correction alone preserves the physical reading but requires a new comparison.
  const edited = sameCountBasis ? { ...previous, ...fields } : { ...fields, _id: previous._id, confirmed: false };
  if (fields.bookQuantity !== previous.bookQuantity) edited.confirmed = false;
  report.quantityLines[index] = edited;
  validateLedger(report, [edited]);
  const reopened = previous.confirmed && !edited.confirmed ? ' Cần xác nhận lại số thực kiểm.' : '';
  const evidence = quantityEvidence(report);
  return `Sửa dòng đối chiếu. Trước: ${describeLine(previous)}, ${describeCount(previous, evidence)}. Sau: ${describeLine(edited)}, ${describeCount(edited, evidence)}.${reopened}`;
}

function removeLedgerLine(report, req) {
  const [removed] = report.quantityLines.splice(lineIndex(report, req.params.lineId), 1);
  checkGroupedLedgerLinks(report);
  return `Bỏ dòng đối chiếu ${describeLine(removed)}, ${describeCount(removed, quantityEvidence(report))}.`;
}

function countLedgerLine(report, req) {
  const line = report.quantityLines[lineIndex(report, req.params.lineId)];
  const { confirmed, countedQuantity, inspectorName, note } = req.body;
  if ((line.mode === 'bulk') !== (countedQuantity !== undefined)) {
    throw quantityError(400, line.mode === 'bulk' ? 'Cần nhập số lượng đếm theo lô, có thể bằng 0.' : 'Dòng theo mã tự tính số thực kiểm từ các tài sản liên kết.');
  }
  const attribution = inventoryAttribution(req.user, inspectorName);
  const evidence = quantityEvidence(report);
  const before = describeCount(line, evidence);
  if (line.mode === 'bulk') line.countedQuantity = countedQuantity;
  const after = quantityProgress(line, evidence);
  if (confirmed && after.unitConflict) {
    throw quantityError(409, 'Các số lượng liên kết có đơn vị tính khác nhau. Hãy sửa đơn vị tính hoặc tách dòng sổ trước khi xác nhận.');
  }
  if (confirmed && !after.ready) {
    throw quantityError(409, 'Cần liên kết và kiểm xong tất cả tài sản của dòng sổ trước khi xác nhận.');
  }
  line.confirmed = confirmed;
  Object.assign(line, attribution);
  if (note !== undefined) line.note = note;
  return `${confirmed ? 'Xác nhận đã kiểm xong' : 'Lưu số đang kiểm'} dòng ${describeLine(line)}. Trước: ${before}. Sau: ${describeCount(line, evidence)}.`;
}

function writeQuantity(operation, { count = false, created = false } = {}) {
  return async (req, res, next) => {
    try {
      const scope = count ? inventoryCounterWriteScope(req.user) : {};
      const updated = await withTransactionalAudit(async ({ session, audit }) => {
        await lockInventoryActor(req.user, session);
        const report = await InventoryAudit.findOne({ _id: req.params.id, ...scope }).select('+completionToken').session(session).lean();
        if (!report) throw quantityError(isHcth(req.user) ? 404 : 403, 'Không thể truy cập biên bản để ghi đối chiếu.');
        if (report.status !== 'Đang kiểm kê' || report.completionToken || (report.revision ?? 0) !== req.body.expectedRevision) {
          throw quantityError(409, 'Biên bản đã chốt hoặc vừa thay đổi. Vui lòng tải lại trước khi ghi đối chiếu.');
        }
        if (!report.department || !['department', 'selection'].includes(report.creationScope)
          || report.items.some(item => item.department !== report.department)) {
          throw quantityError(409, 'Cần biên bản có phạm vi và đơn vị xác định để đối chiếu sổ.');
        }
        report.quantityLines ??= [];
        const details = operation(report, req);
        const saved = await InventoryAudit.findOneAndUpdate({
          _id: report._id, ...scope, status: 'Đang kiểm kê', completionToken: { $exists: false },
          ...inventoryRevisionFilter(req.body.expectedRevision),
        }, { $set: { quantityLines: report.quantityLines }, $inc: { revision: 1 } },
        { session, returnDocument: 'after', runValidators: true }).lean();
        if (!saved) throw quantityError(409, 'Biên bản vừa thay đổi; vui lòng tải lại.');
        await audit({ action: 'CẬP NHẬT', entity: 'Biên bản kiểm kê', entityId: String(saved._id), user: req.user.username, details });
        return saved;
      });
      return res.status(created ? 201 : 200).json(await inventoryReportResponse(updated, req.user));
    } catch (error) { return next(error); }
  };
}

export function registerInventoryQuantityRoutes(router) {
  const base = '/audits/:id/quantity-lines';
  router.post(base, authMiddleware, requireHcth, validateBody(editQuantityLineSchema), writeQuantity(addLedgerLines, { created: true }));
  router.post(base + '/import', authMiddleware, requireHcth, validateBody(importQuantityLedgerSchema), writeQuantity(addLedgerLines, { created: true }));
  router.put(base + '/:lineId', authMiddleware, requireHcth, validateBody(editQuantityLineSchema), writeQuantity(editLedgerLine));
  router.post(base + '/:lineId/remove', authMiddleware, requireHcth, validateBody(inventoryRevisionSchema), writeQuantity(removeLedgerLine));
  router.put(base + '/:lineId/count', authMiddleware, validateBody(countQuantityLineSchema), writeQuantity(countLedgerLine, { count: true }));
}
