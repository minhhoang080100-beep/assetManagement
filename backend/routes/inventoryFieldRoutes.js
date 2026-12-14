import mongoose from 'mongoose';
import InventoryAudit from '../models/InventoryAudit.js';
import InventoryCampaign from '../models/InventoryCampaign.js';
import Equipment from '../models/Equipment.js';
import AttachmentUpload from '../models/AttachmentUpload.js';
import { authMiddleware } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { isHcth, requireHcth } from '../helpers/accessControl.js';
import { inventoryAttribution, inventoryCounterWriteScope, inventoryReportResponse, lockInventoryActor } from '../helpers/inventoryAccess.js';
import { normalizedInventoryPeriod } from '../helpers/inventoryCreation.js';
import { equipmentTagFilter, matchesEquipmentTag } from '../helpers/equipmentIdentity.js';
import { addCurrentInventoryCodes } from '../helpers/inventoryEquipmentCodes.js';
import { inventoryProductGroups } from '../helpers/inventoryProductGroups.js';
import { fieldItemSchema, fieldObservationSchema, roomCountRevisionSchema, resolveFieldObservationSchema } from '../helpers/inventorySchemas.js';
import { inventoryRevisionFilter } from '../helpers/inventoryResults.js';
import { quantityError, reopenLinkedQuantity } from '../helpers/inventoryQuantities.js';
import { withTransactionalAudit } from '../helpers/transactionalAudit.js';

const sameTag = (a, b) => a?.trim().normalize('NFC').toLocaleLowerCase('vi') === b?.trim().normalize('NFC').toLocaleLowerCase('vi');

function requireDraft(report, revision) {
  if (!report.fieldWorkflow) throw quantityError(409, 'Luồng xác minh hiện trường áp dụng cho biên bản mới.');
  if (report.status !== 'Đang kiểm kê' || report.completionToken || (report.revision ?? 0) !== revision) {
    throw quantityError(409, 'Biên bản đã chốt hoặc vừa thay đổi. Vui lòng tải lại.');
  }
}

async function saveDraft(report, update, session) {
  const saved = await InventoryAudit.findOneAndUpdate({
    _id: report._id, status: 'Đang kiểm kê', completionToken: { $exists: false }, ...inventoryRevisionFilter(report.revision ?? 0),
  }, { ...update, $inc: { revision: 1 } }, { session, runValidators: true, returnDocument: 'after' }).lean();
  if (!saved) throw quantityError(409, 'Biên bản vừa thay đổi. Vui lòng tải lại trước khi lưu.');
  return saved;
}

function fieldWrite(operation) {
  return async (req, res, next) => {
    try {
      const writer = inventoryCounterWriteScope(req.user);
      const saved = await withTransactionalAudit(async ({ session, audit }) => {
        await lockInventoryActor(req.user, session);
        const report = await InventoryAudit.findOne({ _id: req.params.id, ...writer }).select('+completionToken').session(session).lean();
        if (!report) throw quantityError(isHcth(req.user) ? 404 : 403, 'Không thể ghi nhận trên biên bản này.');
        requireDraft(report, req.body.expectedRevision);
        await addCurrentInventoryCodes([report], session);
        if (req.body.location && report.fieldLocations?.length && !report.fieldLocations.includes(req.body.location)) {
          throw quantityError(400, 'Vị trí ghi nhận phải nằm trong phạm vi được giao.');
        }
        const recordEvent = (id, details) => audit({ action: 'CẬP NHẬT', entity: 'Biên bản kiểm kê', entityId: String(id), user: req.user.username, details });
        return operation(req, report, session, recordEvent);
      });
      res.json(await inventoryReportResponse(saved, req.user));
    } catch (error) { next(error); }
  };
}

function receipt(user) {
  return inventoryAttribution(user, user.isNamedAccount ? user.fullName : undefined, { requireInspector: false });
}

// Anonymous totals cannot tell us whether an identified asset was included in a
// previous headcount. Persist the earlier readings in the audit log and request
// a fresh count; subtracting one would invent a result at the owning room.
function clearAnonymousCounts(report, groups, update, location) {
  const affected = groups.filter(group => group.count || group.locationCounts?.some(row => !location || row.location === location));
  if (!affected.length) return '';
  const keys = affected.map(group => group.key);
  update.$pull = { productCounts: { key: { $in: keys } }, roomProductCounts: { key: { $in: keys }, ...(location && { location }) } };
  return affected.map(group => {
    const before = (group.locationCounts?.length ? group.locationCounts.filter(row => !location || row.location === location) : [group.count])
      .map(r => [r.location || group.department, r.actualQuantity, r.checkedBy, r.checkedAt, r.note].filter(v => v != null && v !== '').join(' · ')).join('; ');
    return ' Cần đếm lại ' + group.name + ' (lần ghi trước: ' + before + ').'
      + reopenLinkedQuantity(update, report.quantityLines, 'equipmentCodes', group.equipmentCodes[0]);
  }).join('');
}

function observedItemUpdate(report, code, fields) {
  const index = report.items.findIndex(item => item.equipmentCode === code);
  if (index === -1) throw quantityError(409, 'Thiết bị không thuộc biên bản này.');
  const item = report.items[index];
  const update = { $set: {}, $unset: {} };
  for (const field of ['actualStatus', 'condition', 'recommendation', 'inspectorName', 'identityEvidence', ...Object.keys(fields)]) {
    const key = 'items.' + index + '.' + field;
    if (fields[field] !== undefined) update.$set[key] = fields[field];
    else if (item[field] !== undefined) update.$unset[key] = 1;
  }
  let reopened = reopenLinkedQuantity(update, report.quantityLines, 'equipmentCodes', code);
  if (item.countPolicy !== 'individual') {
    update.$set['items.' + index + '.countPolicy'] = 'individual';
    reopened += clearAnonymousCounts(report, inventoryProductGroups(report).filter(group => group.equipmentCodes.includes(code)), update);
  }
  if (!Object.keys(update.$unset).length) delete update.$unset;
  return { update, reopened };
}

async function recordItem(req, report, session, log) {
  const { method, location, tag, evidence, note = '' } = req.body;
  const item = report.items.find(row => matchesEquipmentTag(row, req.params.equipmentCode));
  if (!item || item.countPolicy !== 'individual') throw quantityError(409, 'Thiết bị đếm theo nhóm có thể ghi nhận tại phòng để HCTH ghép theo mã hoặc serial.');
  if ((item.fieldMatchLocked || item.identificationMethod === 'reconciled') && (method === 'missing'
    || !sameTag(item.observedLocation, location) || (item.observedDepartment && !sameTag(item.observedDepartment, report.department)))) {
    throw quantityError(409, 'Thiết bị đã ghép với ghi nhận tại ' + item.observedLocation + '. Hãy kiểm tra lại vị trí trước khi thay kết quả.');
  }
  const code = item.equipmentCode;
  if (method === 'tag' && !matchesEquipmentTag(item, tag)) throw quantityError(400, 'Mã trên tem không trùng với thiết bị đang kiểm.');
  const fields = { ...receipt(req.user), presence: method === 'missing' ? 'missing' : 'found', observedLocation: location, observedDepartment: report.department,
    identificationMethod: method, identityEvidence: tag ?? evidence, note };
  const { update, reopened } = observedItemUpdate(report, code, fields);
  const saved = await saveDraft(report, update, session);
  await log(report._id, `Kiểm từng chiếc ${code}. Trước: ${item.presence}, ${item.observedLocation || ''}, ${item.identityEvidence || ''}. Sau: ${fields.presence}, nơi kiểm ${location}, căn cứ ${tag || evidence || note}.${reopened}`);
  return saved;
}

async function observe(req, report, session, log) {
  const { equipmentName, location, tag, serial, evidence, photo } = req.body;
  if (photo && !(await AttachmentUpload.exists({ path: photo, uploadedById: req.user.id, contentType: /^image\// }).session(session))) {
    throw quantityError(400, 'Ảnh phải được tải lên từ tài khoản đang ghi nhận.');
  }
  const taggedItem = tag && report.items.find(item => matchesEquipmentTag(item, tag));
  if (tag && report.fieldObservations?.some(row => row.status === 'pending' && (sameTag(row.tag, tag)
    || (taggedItem && matchesEquipmentTag(taggedItem, row.tag))))) {
    throw quantityError(409, 'Tem này đã có một ghi nhận chờ đối chiếu trong biên bản.');
  }
  const observation = { ...receipt(req.user), _id: new mongoose.Types.ObjectId(), status: 'pending', equipmentName, location, tag, serial, evidence, photo };
  const saved = await saveDraft(report, { $push: { fieldObservations: observation } }, session);
  await log(report._id, `Ghi hiện trường ${observation._id}: ${equipmentName}, ${location}, ${evidence}.`);
  return saved;
}

async function resolve(req, report, session, log) {
  const index = (report.fieldObservations || []).findIndex(row => String(row._id) === req.params.entryId);
  const entry = report.fieldObservations?.[index];
  if (entry?.status !== 'pending') throw quantityError(409, 'Ghi nhận đã xử lý hoặc không có trong biên bản.');
  const { outcome, reason, equipmentCode, reportId, targetRevision } = req.body;
  const path = 'fieldObservations.' + index + '.';
  const resolution = { status: outcome, resolutionNote: reason, resolvedAt: new Date(), resolvedBy: req.user.username };
  let update = { $set: {} };
  if (outcome === 'matched') {
    const sameReport = String(report._id) === reportId;
    const target = sameReport ? report : await InventoryAudit.findById(reportId).select('+completionToken').session(session).lean();
    if (!target || String(target.campaignId ?? '') !== String(report.campaignId ?? '')
      || normalizedInventoryPeriod(target.period) !== normalizedInventoryPeriod(report.period)) throw quantityError(409, 'Biên bản đối chiếu phải cùng kỳ và cùng đợt.');
    if (!sameReport) await addCurrentInventoryCodes([target], session);
    if (!sameReport && report.campaignId) {
      // Serialize with a concurrent recount replacing a signed report, even when the target
      // item was already found and attaching this observation would only write the source.
      const pinned = await InventoryCampaign.updateOne({
        _id: report.campaignId, closedAt: null, 'rooms.reportId': { $all: [report._id, target._id] },
      }, { $inc: { __v: 1 } }, { session, timestamps: false });
      if (!pinned.matchedCount) throw quantityError(409, 'Chỉ ghép giữa các biên bản đang được dùng trong cùng một kỳ đang mở. Hãy chọn lại phiên bản hiện hành.');
    }
    const item = target.items.find(row => matchesEquipmentTag(row, equipmentCode));
    if (!item || !target.fieldWorkflow) throw quantityError(409, 'Thiết bị không thuộc biên bản hiện trường đã chọn.');
    if ((target.revision ?? 0) !== targetRevision) throw quantityError(409, 'Biên bản của đơn vị quản lý vừa thay đổi.');
    const correction = req.body.tagCorrection;
    if (entry.tag && !matchesEquipmentTag(item, entry.tag)) {
      if (!correction || correction.observedTag !== entry.tag || correction.verifiedCode !== item.equipmentCode) {
        throw quantityError(409, 'Mã tem đã đọc khác mã thiết bị được chọn. HCTH cần xác nhận tem sai và ghi căn cứ nhận diện chiếc thực tế.');
      }
      resolution.tagCorrection = { ...correction, verifiedBy: req.user.username, verifiedAt: resolution.resolvedAt };
      await log(report._id, `Đính chính tem cho ghi nhận ${entry._id}: ${entry.tag} → ${equipmentCode}. Căn cứ: ${correction.evidence}.`);
    } else if (correction) throw quantityError(400, 'Chỉ đính chính tem khi mã đã đọc khác mã được đối chiếu.');
    const serial = entry.serial || req.body.verifiedSerial;
    if (serial && (!item.serial || !sameTag(item.serial, serial))) throw quantityError(409, 'Serial ghi nhận khác serial của thiết bị hoặc hồ sơ chưa có serial.');
    if (serial && !entry.tag && (target.items.filter(other => sameTag(other.serial, serial)).length !== 1 ||
      await Equipment.exists({ archivedAt: null, 'assetProfile.values.serial': serial,
        ...(item.equipmentId ? { _id: { $ne: item.equipmentId } } : { code: { $ne: item.currentCode || item.equipmentCode } }),
      }).collation({ locale: 'vi', strength: 2 }).session(session))) {
      throw quantityError(409, 'Serial được ghi cho nhiều thiết bị. Hãy xác minh bằng tem trước khi ghép.');
    }
    if (item.countPolicy !== 'individual' && !entry.tag && !serial) {
      throw quantityError(409, 'Cần mã trên tem hoặc serial khớp hồ sơ để tách chiếc này khỏi số đếm nhóm.');
    }
    if (serial) resolution.verifiedSerial = serial;
    Object.assign(resolution, { targetReport: target._id, targetCode: item.equipmentCode, targetDepartment: item.department, targetName: item.equipmentName });
    const knownPlace = item.presence === 'found' && item.observedLocation;
    const seenDepartment = item.observedDepartment ?? (item.identificationMethod !== 'reconciled' ? target.department : undefined);
    if (knownPlace && (!sameTag(knownPlace, entry.location) || (seenDepartment && !sameTag(seenDepartment, report.department)))) {
      throw quantityError(409, 'Thiết bị đã được ghi nhận ở vị trí khác: ' + [seenDepartment, knownPlace].filter(Boolean).join(' · ') + '.');
    }
    if (!knownPlace || item.countPolicy !== 'individual') {
      requireDraft(target, targetRevision);
      const fields = { presence: 'found', identificationMethod: 'reconciled', identityEvidence: correction?.evidence ?? serial ?? entry.tag ?? entry.evidence,
        observedLocation: entry.location, observedDepartment: report.department, fieldMatchLocked: true, note: reason, checkedAt: entry.checkedAt, checkedBy: entry.checkedBy,
        checkedById: entry.checkedById, checkedByName: entry.checkedByName, inspectorName: entry.inspectorName };
      const change = observedItemUpdate(target, item.equipmentCode, fields);
      if (sameReport) update = change.update;
      else await saveDraft(target, change.update, session);
      await log(target._id, `Đối chiếu ${entry._id} tại ${entry.location} từ biên bản ${report._id} vào ${equipmentCode}. ${reason}.${change.reopened}`);
    } else if (target.status === 'Đang kiểm kê' && !item.fieldMatchLocked) {
      requireDraft(target, targetRevision);
      const prefix = 'items.' + target.items.indexOf(item) + '.';
      const link = { $set: { [prefix + 'fieldMatchLocked']: true, [prefix + 'observedDepartment']: report.department } };
      if (sameReport) update = link;
      else await saveDraft(target, link, session);
    }
    if (!sameReport && !report.fieldObservations.some(row => row.status === 'matched'
      && String(row.targetReport) === reportId && row.targetCode === item.equipmentCode)) {
      const groups = inventoryProductGroups(report).filter(group => group.countPolicy !== 'individual'
        && (sameTag(group.name, item.equipmentName) || sameTag(group.name, entry.equipmentName)));
      const room = report.fieldLocations?.length > 1 ? entry.location : undefined;
      const reopened = clearAnonymousCounts(report, groups, update, room);
      if (reopened) await log(report._id, 'Tách thiết bị thuộc ' + item.department + ' khỏi số đếm cùng loại tại phòng.' + reopened);
    }
  } else if (outcome === 'extra') {
    if (entry.serial && (report.items.some(i => sameTag(i.serial, entry.serial)) ||
      await Equipment.exists({ 'assetProfile.values.serial': entry.serial }).collation({ locale: 'vi', strength: 2 }).session(session))) {
      throw quantityError(409, 'Serial đã có trong danh mục. Hãy ghép ghi nhận với đúng thiết bị.');
    }
    if (entry.tag && (report.items.some(i => sameTag(i.equipmentCode, entry.tag) || matchesEquipmentTag(i, entry.tag))
      || report.extras?.some(row => sameTag(row.equipmentCode, entry.tag))
      || await Equipment.exists(equipmentTagFilter(entry.tag)).collation({ locale: 'vi', strength: 2 }).session(session))) {
      throw quantityError(409, 'Mã tem đã có trong danh mục hoặc biên bản. Hãy đối chiếu với chiếc đã ghi.');
    }
    const extraId = new mongoose.Types.ObjectId();
    resolution.extraId = extraId;
    update.$push = { extras: { _id: extraId, equipmentName: entry.equipmentName, equipmentCode: entry.tag,
      actualQuantity: 1, note: [entry.location, entry.evidence, reason].join(' · '),
      checkedAt: entry.checkedAt, checkedBy: entry.checkedBy, checkedById: entry.checkedById, checkedByName: entry.checkedByName,
      inspectorName: entry.inspectorName } };
  }
  for (const [key, value] of Object.entries(resolution)) update.$set[path + key] = value;
  const saved = await saveDraft(report, update, session);
  await log(report._id, `Đối chiếu ghi nhận ${entry._id}: ${outcome} ${equipmentCode ?? ''} ${reportId ?? ''}. ${reason}.`);
  return saved;
}

export function registerInventoryFieldRoutes(router) {
  router.put('/audits/:id/room-visit', authMiddleware, validateBody(roomCountRevisionSchema), fieldWrite(async (req, report, session, log) => {
    if (!report.department || (report.fieldLocations?.length ?? 0) <= 1 && (report.items.length || report.extras?.length || report.quantityLines?.length)) {
      throw quantityError(409, 'Xác nhận phòng trống chỉ áp dụng khi biên bản chưa có dòng số lượng.');
    }
    const rooms = report.fieldLocations?.length ? report.fieldLocations : [report.department];
    const location = req.body.location ?? (rooms.length === 1 ? rooms[0] : '');
    if (!rooms.includes(location) || report.roomVisits?.some(visit => visit.location === location)) throw quantityError(409, 'Chọn một phòng còn chờ kiểm trong phạm vi.');
    const saved = await saveDraft(report, { $push: { roomVisits: { location, checkedBy: req.user.username, checkedAt: new Date() } } }, session);
    await log(report._id, 'Đã đi hết phạm vi ' + location + ' và xác nhận đã ghi các phát hiện tại phòng.');
    return saved;
  }));
  router.put('/audits/:id/items/:equipmentCode/field-result', authMiddleware, validateBody(fieldItemSchema), fieldWrite(recordItem));
  router.post('/audits/:id/field-observations', authMiddleware, validateBody(fieldObservationSchema), fieldWrite(observe));
  router.post('/audits/:id/field-observations/:entryId/resolve', authMiddleware, requireHcth, validateBody(resolveFieldObservationSchema), fieldWrite(resolve));
}
