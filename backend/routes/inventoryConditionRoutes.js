import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import InventoryConditionDraft from '../models/InventoryConditionDraft.js';
import { authMiddleware, authorizeRoles } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { lockBusinessActor } from '../helpers/businessActor.js';
import { withTransactionalAudit } from '../helpers/transactionalAudit.js';
import { annualAssets, annualRecord, incomingDrafts, transferDraftsFor } from '../helpers/currentInventoryCondition.js';

const router = Router();
const period = 2026;
const scope = { period, site: { $in: ['CL', 'BT'] } };
const fields = 'period kind site equipmentId code name department previousPercent suggestedPercent sourcePercent basis '
  + 'sourceRef source2026Ref note needsReview holdSuggestion manualPercent omitPercent reviewNote revision reviewedAt reviewedBy';
const reviewSchema = z.object({
  expectedRevision: z.number().int().min(0),
  percent: z.number().min(0).max(100).nullable(),
  omitPercent: z.boolean().default(false),
  note: z.string().trim().max(1000),
}).strict().refine(row => !row.omitPercent || (row.percent === null && row.note !== ''),
  'Khi bỏ tỷ lệ phải để trống phần trăm và ghi lý do.');

router.use(authMiddleware);
router.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });
router.get('/2026', authorizeRoles('HCTH', 'DIRECTOR'), async (_req, res) => {
  const rows = await InventoryConditionDraft.find({ ...scope, kind: { $in: ['equipment', 'exception'] } })
    .select(fields).sort({ site: 1, department: 1, code: 1, sourceRef: 1, _id: 1 }).lean();
  if (!rows.length) return res.status(404).json({ message: 'Chưa có bảng tình trạng kiểm kê năm 2026.' });
  const registered = rows.filter(row => row.kind === 'equipment');
  const assets = await annualAssets(registered.map(row => row.equipmentId), { includeTransfers: true });
  const byId = new Map(assets.map(asset => [String(asset._id), asset]));
  const registeredIds = new Set(registered.map(row => String(row.equipmentId)));
  const incoming = await transferDraftsFor(assets.filter(asset => !registeredIds.has(String(asset._id))));
  const records = registered.map(row => annualRecord(row, byId.get(String(row.equipmentId))));
  for (const row of incoming) {
    records.push({ ...annualRecord(row, byId.get(String(row.equipmentId))), fromTransfer: true });
  }
  return res.json({ records, exceptions: rows.filter(row => row.kind === 'exception') });
});

function sameReview(row, input) {
  return (row.manualPercent ?? null) === input.percent && (row.reviewNote ?? '') === input.note
    && (row.omitPercent ?? false) === input.omitPercent;
}

function describe(row) {
  if (row.omitPercent) return 'Bỏ tỷ lệ';
  return row.manualPercent == null ? 'Dùng tỷ lệ từ nguồn hoặc quy tắc' : row.manualPercent + '%';
}

router.put('/2026/:id', authorizeRoles('HCTH'), validateBody(reviewSchema), async (req, res) => {
  const absent = () => res.status(404).json({ message: 'Không tìm thấy thiết bị trong bảng tình trạng năm 2026.' });
  if (!mongoose.isObjectIdOrHexString(req.params.id)) return absent();
  const filter = { ...scope, kind: 'equipment', _id: req.params.id };
  const load = () => InventoryConditionDraft.findOne(filter).select(fields).lean();
  const present = async row => res.json(annualRecord(row, (await annualAssets([row.equipmentId]))[0]));
  const input = req.body;
  let before = await load();
  let transfer;
  if (!before && mongoose.isObjectIdOrHexString(req.query.receivedEquipment)) {
    if (await InventoryConditionDraft.exists({ ...scope, kind: 'equipment', equipmentId: req.query.receivedEquipment, _id: { $ne: req.params.id } })) return absent();
    [transfer] = await incomingDrafts({ _id: req.query.receivedEquipment });
    if (transfer && String(transfer._id) === req.params.id) before = transfer;
  }
  if (!before) return absent();
  const retryMatches = row => row?.revision === input.expectedRevision + 1 &&
    row.reviewedBy === req.user.username && sameReview(row, input);
  if (retryMatches(before) || ((before.revision ?? 0) === input.expectedRevision && sameReview(before, input))) {
    const presented = annualRecord(before, (await annualAssets([before.equipmentId]))[0]);
    return res.json(transfer ? { ...presented, fromTransfer: true } : presented);
  }
  const conflict = Object.assign(new Error('Dòng này vừa được sửa. Hãy tải lại để xem thay đổi.'), { statusCode: 409 });
  if ((before.revision ?? 0) !== input.expectedRevision) throw conflict;
  try {
    const saved = await withTransactionalAudit(async ({ session, audit }) => {
      await lockBusinessActor(req.user, session);
      if (transfer) {
        await InventoryConditionDraft.collection.updateOne({ _id: transfer._id }, { $setOnInsert: transfer }, { session, upsert: true });
      }
      const updated = await InventoryConditionDraft.findOneAndUpdate({
        ...filter, revision: input.expectedRevision === 0 ? { $in: [0, null] } : input.expectedRevision,
      }, {
        $set: { manualPercent: input.percent, omitPercent: input.omitPercent, reviewNote: input.note,
          reviewedBy: req.user.username, reviewedAt: new Date() },
        $inc: { revision: 1 },
      }, { session, returnDocument: 'after', runValidators: true }).select(fields).lean();
      if (!updated) throw conflict;
      await audit({ action: 'CẬP NHẬT', entity: 'Tình trạng kiểm kê dự kiến', entityId: String(updated._id),
        user: req.user.username, details: `Kỳ ${period} · ${updated.code}. ${describe(before)} → ${describe(updated)}. `
          + `Ghi chú trước: ${before.reviewNote || '—'}. Ghi chú sau: ${updated.reviewNote || '—'}.` });
      return updated;
    });
    return present(saved);
  } catch (error) {
    // A parallel retry may have committed the identical edit while this call was waiting for the actor lock.
    if (error === conflict || (transfer && error.code === 11000 && error.keyPattern?._id)) {
      const latest = await load();
      if (retryMatches(latest)) return present(latest);
      throw conflict;
    }
    throw error;
  }
});

export default router;
