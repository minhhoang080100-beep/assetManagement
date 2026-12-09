import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import Equipment from '../models/Equipment.js';
import User from '../models/User.js';
import { officialCodeFilter } from '../helpers/equipmentIdentity.js';
import { lockBusinessActor as lockActor } from '../helpers/businessActor.js';
import RepairRequest from '../models/RepairRequest.js';
import MaintenancePlan from '../models/MaintenancePlan.js';
import DisposalRequest from '../models/DisposalRequest.js';
import { authMiddleware } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { withTransactionalAudit } from '../helpers/transactionalAudit.js';
import { CLOSED_MAINTENANCE_ITEMS } from '../helpers/maintenanceStatus.js';
import { equipmentReferenceFilter } from '../helpers/equipmentWorkflowReservation.js';
import { requireHcth } from '../helpers/accessControl.js';
import { noteMovementReceipts } from '../helpers/campaignMovementReview.js';
import {
  buildMovement, createMovementSchema, custodyAtDay, decideMovementSchema, decisionRights, movementActor,
  movementError, movementReadScope, movementState, movementView, receiveBatchSchema, transferBatchSchema,
} from '../helpers/assetMovement.js';

const router = Router();
const projection = 'code legacyCode importedCode name department status archivedAt workflowReservation assetMovements movementRevision';
router.use(authMiddleware);

function receiverFilter(user) {
  return { _id: { $ne: user.id }, isActive: { $ne: false }, role: { $in: ['USER', 'MANAGER', 'HCTH'] } };
}

router.get('/destinations', async (req, res, next) => {
  try {
    const departments = await User.distinct('department', receiverFilter(req.user));
    res.json(departments.filter(Boolean).sort((a, b) => a.localeCompare(b, 'vi')));
  } catch (error) { next(error); }
});

async function requireRecipient(user, department, session) {
  if (!await User.exists({ ...receiverFilter(user), department }).session(session)) {
    throw movementError(409, 'Đơn vị nhận cần có một tài khoản nghiệp vụ đang hoạt động để xác nhận giao nhận.');
  }
}

router.get('/', async (req, res, next) => {
  try {
    const assets = await Equipment.find(movementReadScope(req.user)).select(projection).sort({ code: 1 }).lean();
    res.json(assets.filter(a => (a.status !== 'Thanh lý' && !a.archivedAt) || a.assetMovements?.length)
      .map(a => movementView(req.user, a)));
  } catch (error) { next(error); }
});

router.get('/:code/as-of', async (req, res, next) => {
  try {
    const asset = await Equipment.findOne({ $and: [officialCodeFilter(req.params.code), movementReadScope(req.user)] }).select(projection).lean();
    if (!asset) throw movementError(404, 'Không tìm thấy thiết bị trong phạm vi giao nhận.');
    res.json({ custody: custodyAtDay(req.user, asset, req.query.date) });
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
    next(error);
  }
});

// Older active records may predate equipment reservations.
async function ensureMovable(assets, session) {
  if (assets.some(asset => asset.status === 'Đang sửa chữa' || asset.workflowReservation?.workflowId)) {
    throw movementError(409, 'Thiết bị có quy trình sửa chữa, bảo dưỡng hoặc thanh lý đang xử lý.');
  }
  const related = { $or: assets.flatMap(asset => equipmentReferenceFilter(asset).$or) };
  const disposalReferences = { $or: assets.flatMap(asset => equipmentReferenceFilter(asset, { idFields: ['equipmentId', 'activeEquipmentId'] }).$or) };
  const repair = await RepairRequest.exists({
    archivedAt: null, status: { $in: ['Chờ duyệt', 'Đã tiếp nhận', 'TGĐ phê duyệt', 'Đang sửa chữa'] },
    ...related,
  }).session(session);
  const maintenance = !repair && await MaintenancePlan.exists({
    archivedAt: null, status: { $in: ['Đang lập', 'Chờ duyệt', 'TGĐ phê duyệt'] },
    items: { $elemMatch: { status: { $nin: CLOSED_MAINTENANCE_ITEMS }, ...related } },
  }).session(session);
  const disposal = !repair && !maintenance && await DisposalRequest.exists({
    status: { $in: ['Chờ duyệt', 'TGĐ phê duyệt'] },
    ...disposalReferences,
  }).session(session);
  if (repair || maintenance || disposal) throw movementError(409, 'Thiết bị còn hồ sơ nghiệp vụ chưa kết thúc.');
}

async function changeMovement(req, res, next, update, status) {
  try {
    const result = await withTransactionalAudit(async ({ session, audit }) => {
      await lockActor(req.user, session);
      const asset = await Equipment.findOne({ $and: [officialCodeFilter(req.params.code), movementReadScope(req.user)] })
        .select(projection).session(session);
      if (!asset) throw movementError(404, 'Không tìm thấy thiết bị trong phạm vi giao nhận.');
      if ((asset.movementRevision || 0) !== req.body.revision) throw movementError(409, 'Phiếu giao nhận vừa thay đổi. Vui lòng tải lại.');
      const details = await update(asset, session);
      asset.movementRevision = (asset.movementRevision || 0) + 1;
      await asset.save({ session, validateModifiedOnly: true });
      await audit({ action: 'CẬP NHẬT', entity: 'Giao nhận thiết bị', entityId: asset.code, user: req.user.username, details });
      return movementView(req.user, asset.toObject());
    });
    res.status(status).json(result);
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
    next(error);
  }
}

async function batchTransfer(req, res, next, receiving) {
  const batchId = receiving ? req.params.batchId : randomUUID();
  try {
    if (receiving && !/^[0-9a-f-]{36}$/i.test(batchId)) throw movementError(400, 'Mã lô không hợp lệ.');
    const { items, purpose, toDepartment, effectiveOn, reference, note } = req.body;
    await withTransactionalAudit(async ({ session, audit }) => {
      await lockActor(req.user, session);
      if (!receiving) await requireRecipient(req.user, toDepartment, session);
      const expected = new Map(items.map(item => [item.code, item]));
      const assets = await Equipment.find({ $and: [officialCodeFilter({ $in: [...expected.keys()] }), movementReadScope(req.user)] })
        .select(projection).sort({ code: 1 }).session(session).lean();
      if (assets.length !== items.length) throw movementError(404, 'Có thiết bị ngoài phạm vi hoặc đã đổi mã. Vui lòng tải lại danh sách.');
      const now = new Date();
      const operations = assets.map(asset => {
        const item = expected.get(asset.code) || expected.get(asset.legacyCode);
        if ((asset.movementRevision || 0) !== item.revision || asset.department !== item.fromDepartment) {
          throw movementError(409, 'Hồ sơ ' + asset.code + ' vừa thay đổi. Hãy đối chiếu lại danh sách.');
        }
        const filter = { _id: asset._id, department: item.fromDepartment, archivedAt: null,
          status: { $ne: 'Thanh lý' }, movementRevision: item.revision || { $in: [0, null] } };
        if (!receiving) {
          const move = buildMovement(asset, req.user, { kind: 'transfer', toDepartment, effectiveOn, reference, note }, now);
          return { updateOne: { filter, update: {
            $push: { assetMovements: { ...move, batchId, batchPurpose: purpose } }, $inc: { movementRevision: 1 },
          } } };
        }
        const { pending } = movementState(asset);
        if (!pending || pending.kind !== 'transfer' || pending.batchId !== batchId) {
          throw movementError(409, 'Phiếu của ' + asset.code + ' đã thay đổi hoặc thuộc lô khác.');
        }
        if (!decisionRights(req.user, pending).receive) throw movementError(403, 'Chỉ bên nhận mới xác nhận các thiết bị đã tiếp nhận.');
        return { updateOne: { filter: { ...filter, 'assetMovements._id': pending._id }, update: {
          $set: { department: pending.toDepartment, 'assetMovements.$.status': 'received',
            'assetMovements.$.decidedAt': now, 'assetMovements.$.decidedBy': movementActor(req.user),
            'assetMovements.$.decisionNote': note || '' },
          $inc: { movementRevision: 1 }, $unset: { custodianName: 1 },
        } } };
      });
      await ensureMovable(assets, session);
      const result = await Equipment.bulkWrite(operations, { session, ordered: true });
      if (result.matchedCount !== items.length) throw movementError(409, 'Có thiết bị vừa thay đổi. Vui lòng tải lại lô.');
      if (receiving) await noteMovementReceipts(assets.map(asset => {
        const { pending } = movementState(asset);
        return { equipmentCode: asset.code, legacyCode: asset.legacyCode, reference: pending.reference, fromDepartment: pending.fromDepartment,
          toDepartment: pending.toDepartment, effectiveOn: pending.effectiveOn, receivedAt: now, actor: req.user.username };
      }), session);
      await audit({ action: 'CẬP NHẬT', entity: 'Giao nhận thiết bị', entityId: batchId, user: req.user.username,
        details: (receiving ? 'Xác nhận tiếp nhận' : 'Lập lô điều chuyển theo ' + reference) + ' · ' + assets.map(a => a.code).join(', ') });
    });
    res.status(receiving ? 200 : 201).json({ batchId, count: items.length });
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
    next(error);
  }
}

router.post('/batches/transfers', requireHcth, validateBody(transferBatchSchema), (req, res, next) => batchTransfer(req, res, next, false));
router.post('/batches/:batchId/receive', validateBody(receiveBatchSchema), (req, res, next) => batchTransfer(req, res, next, true));

router.post('/:code', validateBody(createMovementSchema), (req, res, next) =>
  changeMovement(req, res, next, async (asset, session) => {
    const movement = buildMovement(asset, req.user, req.body);
    if (movement.kind !== 'return') await ensureMovable([asset], session);
    await requireRecipient(req.user, movement.toDepartment, session);
    if (!asset.assetMovements) asset.assetMovements = [];
    asset.assetMovements.push(movement);
    return `Lập phiếu ${movement.reference}. ${movement.fromDepartment} → ${movement.toDepartment}. Ngày giao ${movement.effectiveOn}.`;
  }, 201));

router.post('/:code/:id/decision', validateBody(decideMovementSchema), (req, res, next) =>
  changeMovement(req, res, next, async (asset, session) => {
    const { pending } = movementState(asset);
    if (!pending || String(pending._id) !== req.params.id) throw movementError(409, 'Phiếu này không còn chờ xác nhận.');
    const { decision, note } = req.body;
    if (!decisionRights(req.user, pending)[decision]) throw movementError(403, 'Tài khoản không có quyền xác nhận phiếu này.');
    if (decision === 'receive') {
      if (asset.archivedAt || asset.status === 'Thanh lý') throw movementError(409, 'Tài sản đã ngừng hoạt động.');
      if (pending.kind !== 'return') await ensureMovable([asset], session);
      if (pending.kind === 'transfer') {
        if (asset.department !== pending.fromDepartment) throw movementError(409, 'Đơn vị quản lý đã thay đổi. Hãy hủy phiếu và đối chiếu lại.');
        asset.department = pending.toDepartment;
        asset.custodianName = undefined;
        asset.markModified('custodianName');
      }
    }
    pending.status = decision === 'receive' ? 'received' : 'cancelled';
    pending.decidedAt = new Date();
    pending.decidedBy = movementActor(req.user);
    pending.decisionNote = note;
    if (decision === 'receive') await noteMovementReceipts([{ equipmentCode: asset.code, legacyCode: asset.legacyCode, reference: pending.reference,
      fromDepartment: pending.fromDepartment, toDepartment: pending.toDepartment, effectiveOn: pending.effectiveOn,
      receivedAt: pending.decidedAt, actor: req.user.username }], session);
    return `${decision === 'receive' ? 'Xác nhận nhận' : 'Hủy/từ chối'} phiếu ${pending.reference}. ${pending.fromDepartment} → ${pending.toDepartment}.`;
  }, 200));

export default router;
