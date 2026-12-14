import { Router } from 'express';
import Equipment from '../models/Equipment.js';
import EquipmentSupplement from '../models/EquipmentSupplement.js';
import AttachmentUpload from '../models/AttachmentUpload.js';
import { authMiddleware } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { isHcth, requireHcth } from '../helpers/accessControl.js';
import { buildAssetProfileUpdate, inferEquipmentType } from '../helpers/assetProfile.js';
import { lockBusinessActor } from '../helpers/businessActor.js';
import { withTransactionalAudit } from '../helpers/transactionalAudit.js';
import {
  createIdentity, createSupplementSchema, objectId, requestId, resubmitSchema, reviewDecision, reviewSchema,
  submissionId, supplementError, supplementFields, supplementScope, validatedObservation,
} from '../helpers/equipmentSupplement.js';

const router = Router();
const activeEquipment = { archivedAt: null, status: { $ne: 'Thanh lý' } };
const stale = () => supplementError('Đề xuất đã được xử lý hoặc thay đổi. Hãy tải lại.', 409);

router.use(authMiddleware, (req, res, next) => {
  if (!supplementScope(req.user)) return res.status(403).json({ message: 'Tài khoản không có quyền xử lý bổ sung hồ sơ.' });
  return next();
});
router.param('id', (req, res, next, id) => {
  if (!objectId.safeParse(id).success) return res.status(400).json({ message: 'Mã đề xuất không hợp lệ.' });
  return next();
});

function visible(proposal, user) {
  const result = { ...proposal };
  delete result.createFingerprint;
  if (!isHcth(user)) {
    delete result.resolvedEquipmentId;
    delete result.resolvedEquipmentCode;
  }
  return result;
}

router.get('/fields', (_req, res) => res.json(supplementFields));
router.get('/', async (req, res) => {
  const query = supplementScope(req.user);
  if (req.query.requestId !== undefined) {
    query._id = submissionId(req.user, requestId.parse(req.query.requestId));
    query.submittedById = req.user.id;
    query.submittedDepartment = req.user.department;
  }
  if (req.query.equipmentId !== undefined) {
    const id = objectId.parse(req.query.equipmentId);
    if (isHcth(req.user)) query.$or = [{ equipmentId: id }, { resolvedEquipmentId: id }];
    else query.equipmentId = id;
  }
  const lookup = EquipmentSupplement.find(query).sort({ updatedAt: -1, _id: -1 });
  if (req.query.summary === '1') lookup.select('-history -photos -values -reviewNote -acceptedFields -acceptedPhotos -source');
  const entries = await lookup.lean();
  res.json(entries.map(entry => visible(entry, req.user)));
});
router.get('/:id', async (req, res) => {
  const entry = await EquipmentSupplement.findOne({ _id: req.params.id, ...supplementScope(req.user) }).lean();
  if (!entry) throw supplementError('Không tìm thấy đề xuất trong phạm vi được xem.', 404);
  res.json(visible(entry, req.user));
});

async function submissionTarget(id, user, session, originalDepartment) {
  if (!id) return null;
  const scope = originalDepartment ? { department: originalDepartment } : supplementScope(user);
  // Serialize department transfers/retirement with the moment an observation
  // enters the queue, without publishing a profile revision or changing inventory.
  const asset = await Equipment.findOneAndUpdate({ _id: id, ...activeEquipment, ...scope }, {
    $inc: { supplementSubmissionRevision: 1 },
  }, { session, timestamps: false }).select('code legacyCode name department assetProfile.typeCode').lean();
  if (!asset) throw supplementError('Không tìm thấy thiết bị đang sử dụng trong phạm vi gửi đề xuất.', 404);
  if (!asset.department) throw supplementError('Thiết bị chưa có phòng quản lý. Hãy gửi theo diện chưa xác định.');
  return asset;
}

async function verifyPhotos(user, photos, session) {
  if (!photos.length) return;
  const uploads = await AttachmentUpload.find({
    _id: { $in: photos.map(path => path.slice('/uploads/'.length)) },
    uploadedById: user.id, uploadedDepartment: user.department,
    ...(!isHcth(user) && { uploadedAsHcth: { $ne: true } }),
    contentType: { $in: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] },
  }).select('path').session(session).lean();
  const registered = new Set(uploads.map(row => row.path));
  if (photos.some(path => !registered.has(path))) {
    throw supplementError('Ảnh phải được tải lên bằng chính tài khoản hiện tại trong đơn vị.');
  }
}

function auditProposal(audit, user, id, details) {
  return audit({ user: user.username, action: 'CẬP NHẬT', entity: 'Đề xuất bổ sung hồ sơ thiết bị', entityId: String(id), details });
}

async function createReplay(id, fingerprint, user) {
  const existing = await EquipmentSupplement.findOne({ _id: id, submittedById: user.id })
    .select('+createFingerprint').lean();
  if (!existing) return null;
  if (existing.createFingerprint !== fingerprint || existing.submittedDepartment !== user.department) {
    throw supplementError('Mã lần gửi đã dùng cho nội dung hoặc đơn vị khác.', 409);
  }
  return visible(existing, user);
}

router.post('/', validateBody(createSupplementSchema), async (req, res) => {
  const { user, body } = req;
  const { id, fingerprint } = createIdentity(user, body);
  const replay = await createReplay(id, fingerprint, user);
  if (replay) return res.json(replay);
  try {
    const row = await withTransactionalAudit(async ({ session, audit }) => {
      await lockBusinessActor(user, session, { checkIdentity: true });
      const asset = await submissionTarget(body.equipmentId, user, session);
      const observation = validatedObservation(body, asset, user);
      await verifyPhotos(user, observation.photos, session);
      const [entry] = await EquipmentSupplement.create([{
        ...observation, _id: id, createFingerprint: fingerprint,
        equipmentId: asset?._id, equipmentCode: asset?.code, department: asset?.department || user.department,
      }], { session });
      await auditProposal(audit, user, id, 'Gửi thông tin thực tế để HCTH đối chiếu.');
      return entry.toObject({ flattenMaps: true });
    });
    return res.status(201).json(visible(row, user));
  } catch (error) {
    if (error.code === 11000) {
      const duplicate = await createReplay(id, fingerprint, user);
      if (duplicate) return res.json(duplicate);
    }
    throw error;
  }
});

function historySnapshot(row) {
  const { history, _id, equipmentId, equipmentCode, department, createdAt, updatedAt,
    resolvedEquipmentId, resolvedEquipmentCode, ...snapshot } = row;
  return { ...snapshot, recordedAt: updatedAt };
}

async function advance(row, session, set, unset) {
  const update = { $set: set, $push: { history: historySnapshot(row) }, $inc: { revision: 1 } };
  if (unset) update.$unset = unset;
  const result = await EquipmentSupplement.findOneAndUpdate({ _id: row._id, status: row.status, revision: row.revision },
    update, { session, returnDocument: 'after', runValidators: true }).lean();
  if (!result) throw stale();
  return result;
}

router.post('/:id/resubmit', validateBody(resubmitSchema), async (req, res) => {
  const { user, body } = req;
  const row = await withTransactionalAudit(async ({ session, audit }) => {
    await lockBusinessActor(user, session, { checkIdentity: true });
    const entry = await EquipmentSupplement.findOne({ _id: req.params.id, submittedById: user.id,
      submittedDepartment: user.department, ...supplementScope(user) }).session(session).lean();
    if (!entry) throw supplementError('Không tìm thấy đề xuất của tài khoản trong đơn vị.', 404);
    if (entry.revision !== body.expectedRevision || entry.status !== 'NEEDS_INFO') throw stale();
    const asset = await submissionTarget(entry.equipmentId, user, session, entry.department);
    const observation = validatedObservation({ ...body, equipmentName: body.equipmentName ?? entry.equipmentName }, asset, user);
    if (!user.isNamedAccount && observation.submittedByName !== entry.submittedByName) {
      throw supplementError('Cần ghi đúng họ tên người đã gửi đề xuất ban đầu.');
    }
    await verifyPhotos(user, observation.photos, session);
    const updated = await advance(entry, session, { ...observation, status: 'PENDING' },
      { reviewNote: '', reviewedBy: '', reviewedById: '', reviewedAt: '' });
    await auditProposal(audit, user, entry._id, 'Gửi lại thông tin theo yêu cầu làm rõ.');
    return updated;
  });
  res.json(visible(row, user));
});

async function acceptProfile(entry, body, user, session, audit) {
  if (entry.equipmentId && body.equipmentId && String(entry.equipmentId) !== body.equipmentId.toLowerCase()) {
    throw supplementError('Không thể đổi thiết bị của đề xuất đã xác định.');
  }
  const targetId = entry.equipmentId || body.equipmentId;
  if (!targetId) throw supplementError('Cần chọn thiết bị trong danh mục để liên kết đề xuất.');
  const target = { _id: targetId, ...activeEquipment };
  if (entry.equipmentId) target.department = entry.department;
  else {
    if (body.expectedDepartment === undefined) throw supplementError('Cần tải thông tin đơn vị của thiết bị trước khi liên kết.');
    target.department = body.expectedDepartment || { $in: [null, ''] };
  }
  const asset = await Equipment.findOne(target).session(session).lean();
  if (!asset) throw supplementError('Thiết bị đã đổi đơn vị, đã thanh lý hoặc không còn trong danh mục đang sử dụng.', 409);
  const values = Object.fromEntries(body.acceptedFields.map(field => [field, entry.values[field]]));
  const update = buildAssetProfileUpdate(asset, {
    expectedRevision: body.expectedProfileRevision, values, photos: body.acceptedPhotos,
    typeCode: inferEquipmentType(asset), assessment: 'VERIFIED', observedOn: entry.observedOn, source: entry.source,
  }, user.username, new Date(), { confirmExistingPhotos: true });
  Object.assign(update.$push['assetProfile.changes'], { supplementId: entry._id, reportedBy: entry.submittedBy,
    reportedById: entry.submittedById, reportedByName: entry.submittedByName, reportedDepartment: entry.submittedDepartment });
  const revision = body.expectedProfileRevision;
  const result = await Equipment.updateOne({ ...target, 'assetProfile.revision': revision || { $in: [0, null] } },
    update, { session, runValidators: true });
  if (!result.matchedCount) throw supplementError('Hồ sơ thiết bị đã thay đổi. Hãy tải lại trước khi duyệt.', 409);
  await audit({ user: user.username, action: 'CẬP NHẬT', entity: 'Thiết bị', entityId: asset.code,
    details: 'Duyệt thông tin từ đề xuất ' + entry._id + ' của ' + entry.submittedBy });
  return { resolvedEquipmentId: asset._id, resolvedEquipmentCode: asset.code };
}

router.post('/:id/review', requireHcth, validateBody(reviewSchema), async (req, res) => {
  const { body, user } = req;
  const row = await withTransactionalAudit(async ({ session, audit }) => {
    await lockBusinessActor(user, session);
    const entry = await EquipmentSupplement.findById(req.params.id).session(session).lean();
    if (!entry) throw supplementError('Không tìm thấy đề xuất.', 404);
    const canDismissClarification = entry.status === 'NEEDS_INFO' && body.action === 'dismiss';
    if ((entry.status !== 'PENDING' && !canDismissClarification) || entry.revision !== body.expectedRevision) throw stale();
    const status = reviewDecision(body, entry);
    const target = status === 'ACCEPTED' ? await acceptProfile(entry, body, user, session, audit) : {};
    const updated = await advance(entry, session, { ...target, status, reviewedBy: user.username, reviewedById: user.id,
      reviewedAt: new Date(), reviewNote: body.note || '', acceptedFields: body.acceptedFields, acceptedPhotos: body.acceptedPhotos });
    await auditProposal(audit, user, entry._id, { NEEDS_INFO: 'Yêu cầu làm rõ.', DISMISSED: 'Không duyệt đề xuất.',
      ACCEPTED: 'Duyệt ' + body.acceptedFields.length + ' trường và ' + body.acceptedPhotos.length + ' ảnh.' }[status]);
    return updated;
  });
  res.json(visible(row, user));
});

export default router;
