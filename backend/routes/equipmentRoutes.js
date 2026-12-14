import { Router } from 'express';
import { createHash } from 'node:crypto';
import Equipment from '../models/Equipment.js';
import { registerAdditionsFor2026 } from '../helpers/importConditionDrafts.js';
import { authMiddleware, authorizeRoles } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import {
  equipmentImportRequestSchema,
  createEquipmentSchema,
  updateEquipmentSchema,
} from '../helpers/schemas.js';
import { forbid, requireHcth } from '../helpers/accessControl.js';
import { equipmentReadScope, identifiableEquipment, visibleEquipmentWithConditions } from '../helpers/equipmentReadScope.js';
import DisposalRequest from '../models/DisposalRequest.js';
import { lockBusinessActor } from '../helpers/businessActor.js';
import { canUserApproveScope } from '../helpers/delegation.js';
import { allocateDepartmentEquipmentBatch } from '../helpers/equipmentCodes.js';
import { equipmentTagFilter, officialCodeFilter } from '../helpers/equipmentIdentity.js';
import { findDuplicateEquipmentCodes, prepareEquipmentImport, summarizeCodeConflicts } from '../helpers/equipmentImport.js';
import { unreservedEquipmentFilter } from '../helpers/equipmentWorkflowReservation.js';
import { buildAssetProfileUpdate, commonFields, fieldOptions, fieldsByType, profileUpdateSchema, rootFields } from '../helpers/assetProfile.js';
import { assertOwnedAttachmentPaths } from '../helpers/attachmentOwnership.js';
import assetLocationRoutes from './assetLocationRoutes.js';
import equipmentDepartmentRoutes from './equipmentDepartmentRoutes.js';
import { resolveAssetLocation } from '../helpers/assetLocation.js';
import { withTransactionalAudit } from '../helpers/transactionalAudit.js';

const router = Router();
router.use('/locations/directory', assetLocationRoutes);
router.use('/departments/codes', equipmentDepartmentRoutes);

router.get('/catalog/pending-2025', authMiddleware, authorizeRoles('HCTH', 'ADMIN'), async (_req, res, next) => {
  try {
    const rows = await Equipment.db.collection('release_migrations').aggregate([
      { $match: { kind: 'catalog-replacement', period: 2025 } },
      { $sort: { at: -1, _id: -1 } },
      { $limit: 1 },
      { $project: {
        'pending.sourceRef': 1, 'pending.sheet': 1, 'pending.sourceDepartment': 1,
        'pending.name': 1, 'pending.reason': 1, 'pending.proposedCode': 1,
      } },
      { $unwind: { path: '$pending', includeArrayIndex: 'position' } },
      { $match: { 'pending.proposedCode': null } },
      { $group: {
        _id: { sourceRef: '$pending.sourceRef', sheet: '$pending.sheet', sourceDepartment: '$pending.sourceDepartment',
          name: '$pending.name', reason: '$pending.reason' },
        quantity: { $sum: 1 }, firstPosition: { $min: '$position' },
      } },
      { $sort: { firstPosition: 1 } },
      { $replaceWith: { $mergeObjects: ['$_id', { quantity: '$quantity' }] } },
    ]).toArray();
    const totalQuantity = rows.reduce((total, row) => total + row.quantity, 0);
    res.set('Cache-Control', 'private, no-store').json({ totalQuantity, rows });
  } catch (error) { next(error); }
});

// GET /api/equipments
router.get('/', authMiddleware, async (req, res, next) => {
  try {
    const scope = await equipmentReadScope(req.user);
    const equipments = await Equipment.find({ ...scope, archivedAt: null }).select('-assetProfile.changes').sort({ createdAt: -1 });
    res.json(await visibleEquipmentWithConditions(req.user, equipments));
  } catch (error) {
    next(error);
  }
});

router.get('/profile/fields', authMiddleware, (_req, res) => res.json({ commonFields, fieldOptions, fieldsByType, rootFields }));

router.get('/:code/components', authMiddleware, async (req, res, next) => {
  try {
    const scope = await equipmentReadScope(req.user);
    const asset = await Equipment.findOne({ $and: [equipmentTagFilter(req.params.code), scope, identifiableEquipment] })
      .select('code legacyCode assetProfile.values.parentCode').lean();
    if (!asset) return res.status(404).json({ message: 'Không tìm thấy thiết bị trong phạm vi được xem.' });
    const parentCode = asset.assetProfile?.values?.parentCode;
    const relations = [{ 'assetProfile.values.parentCode': { $in: [asset.code, asset.legacyCode].filter(Boolean) } }];
    if (parentCode) relations.push(officialCodeFilter(parentCode));
    const related = await Equipment.find({ archivedAt: null, $and: [scope, { $or: relations }] })
      .select('code legacyCode name department status').sort({ code: 1 }).lean();
    const parent = parentCode && related.find(row => row.code === parentCode || row.legacyCode === parentCode);
    return res.json({ parent: parent || null, components: related.filter(row => row !== parent) });
  } catch (error) { return next(error); }
});

async function updateAssemblyParents(asset, body, username, session) {
  const previous = asset.assetProfile?.values?.parentCode || '';
  const next = body.values.parentCode;
  if (next === undefined || next === previous) return false;
  const conflict = message => Object.assign(new Error(message), { statusCode: 409 });
  if (next) {
    if (next === asset.code || next === asset.legacyCode) throw conflict('Thiết bị không thể làm thành phần của chính nó.');
    if (await Equipment.exists({ archivedAt: null, 'assetProfile.values.parentCode': { $in: [asset.code, asset.legacyCode].filter(Boolean) } }).session(session)) {
      throw conflict('Thiết bị đang có thành phần riêng. Hãy tách thành phần trước khi ghép vào bộ khác.');
    }
  }
  // Write both endpoints in this transaction. Concurrent A -> B and B -> A
  // must conflict and recheck the structure before either can create a cycle.
  for (const [parentCode, attaching] of [[previous, false], [next, true]]) {
    if (!parentCode) continue;
    const parentFilter = attaching ? {
      archivedAt: null, status: { $ne: 'Thanh lý' }, 'assetProfile.values.parentCode': null,
      ...unreservedEquipmentFilter(),
    } : {};
    // Component history is paired by its original number, including detachments
    // recorded after the child was relabelled.
    const membershipCode = asset.legacyCode || asset.code;
    const changed = await Equipment.updateOne({ $and: [officialCodeFilter(parentCode), parentFilter] }, {
      $inc: { 'assetProfile.revision': 1 },
      $push: { 'assetProfile.changes': { recordedAt: new Date(), username, observedOn: body.observedOn,
        source: body.source, assessment: body.assessment,
        fields: [{ key: 'component', before: attaching ? '' : membershipCode, after: attaching ? membershipCode : '' }] } },
    }, { session, runValidators: true });
    if (!changed.matchedCount && attaching) {
      throw conflict('Mã thiết bị chính chưa phù hợp. Hãy chọn thiết bị đang hoạt động, chưa thuộc bộ khác và đã kết thúc hồ sơ sửa chữa, bảo dưỡng hoặc thanh lý đang mở.');
    }
  }
  return true;
}

router.put('/:code/profile', authMiddleware, requireHcth, validateBody(profileUpdateSchema), async (req, res, next) => {
  try {
    const updated = await withTransactionalAudit(async ({ session, audit }) => {
      await lockBusinessActor(req.user, session);
      const filter = { ...equipmentTagFilter(req.params.code), archivedAt: null };
      const asset = await Equipment.findOne(filter).session(session).lean();
      if (!asset) throw Object.assign(new Error('Không tìm thấy thiết bị.'), { statusCode: 404 });
      if (asset.status === 'Thanh lý') throw Object.assign(new Error('Hồ sơ đã thanh lý.'), { statusCode: 409 });
      await assertOwnedAttachmentPaths(req.user, req.body.photos, {
        session, allowExisting: asset.assetProfile?.photos || [], requireHcthUpload: true,
      });
      const values = { ...req.body.values };
      if (req.body.tagStatus === 'VERIFIED') {
        values.locationId = req.body.locationId || '';
        if (req.body.locationId) {
          const location = await resolveAssetLocation(req.body.locationId, req.body.observedOn, session);
          values.tagLocation = location.label;
          values.locationId = location.id;
        }
      }
      const update = buildAssetProfileUpdate(asset, { ...req.body, values }, req.user.username);
      const assemblyChanged = await updateAssemblyParents(asset, req.body, req.user.username, session);
      const revision = req.body.expectedRevision;
      const revisionFilter = revision ? { 'assetProfile.revision': revision } : {
        $or: [{ 'assetProfile.revision': 0 }, { 'assetProfile.revision': null }],
      };
      const result = await Equipment.findOneAndUpdate({ ...filter,
        $and: [revisionFilter, assemblyChanged ? unreservedEquipmentFilter() : {}],
      }, update, {
        session, runValidators: true, returnDocument: 'after',
      });
      if (!result) throw Object.assign(new Error('Hồ sơ đã thay đổi. Hãy tải lại.'), { statusCode: 409 });
      await audit({ action: 'CẬP NHẬT', entity: 'Thiết bị', entityId: result.code,
        user: req.user.username, details: `Cập nhật lý lịch thiết bị (lần ${result.assetProfile.revision})` });
      return result;
    });
    return res.json(updated);
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
    return next(error);
  }
});

// GET /api/equipments/:code
router.get('/:code', authMiddleware, async (req, res, next) => {
  try {
    const filter = { $and: [equipmentTagFilter(req.params.code), identifiableEquipment] };
    const scope = await equipmentReadScope(req.user);
    const equipment = await Equipment.findOne({ $and: [filter, scope] });
    if (!equipment) {
      if (await Equipment.exists(filter)) return forbid(res);
      return res.status(404).json({ message: 'Equipment not found' });
    }
    const [visible] = await visibleEquipmentWithConditions(req.user, [equipment]);
    const canReadDecision = req.user.role !== 'DEPUTY_DIRECTOR' || req.user.department === equipment.department || canUserApproveScope(req.user, 'DISPOSAL');
    if (equipment.status === 'Thanh lý' && canReadDecision) {
      const disposal = await DisposalRequest.findOne({ equipmentId: equipment._id, status: 'Đã thanh lý' })
        .select('decisionReference approvedDate execution completedDate writeOff.recordedAt').sort({ completedDate: -1 }).lean();
      if (disposal) return res.json({ ...visible, disposalReceipt: disposal });
    }
    res.json(visible);
  } catch (error) {
    next(error);
  }
});

// POST /api/equipments
router.post('/', authMiddleware, requireHcth, validateBody(createEquipmentSchema), async (req, res, next) => {
  const { requestId, typeCode = 'TB', ...payload } = req.body;
  const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const creationId = requestId && hash(['manual-equipment', String(req.user.id), requestId]).slice(0, 24);
  const digest = requestId && hash({ typeCode, ...payload });
  const replay = async () => {
    if (!creationId) return false;
    const existing = await Equipment.findById(creationId).select('+manualCreationDigest').lean();
    if (!existing) return false;
    if (existing.manualCreationDigest !== digest) {
      res.status(409).json({ message: 'Lần lưu này đã tạo một thiết bị với thông tin khác. Hãy kiểm tra danh mục trước khi thêm tiếp.' });
    } else {
      delete existing.manualCreationDigest;
      res.json(existing);
    }
    return true;
  };
  try {
    if (await replay()) return;
    const equipment = await withTransactionalAudit(async ({ session, audit }) => {
      await lockBusinessActor(req.user, session);
      const { department, codes: [code] } = await allocateDepartmentEquipmentBatch(payload.department, 1, session);
      const recordedAt = new Date();
      const initialFacts = ['typeCode', 'purchaseYear', 'price', 'specs'].filter(key =>
        req.body[key] != null && req.body[key] !== '').map(key => ({ key, before: '', after: String(req.body[key]) }));
      const created = new Equipment({
        ...payload,
        ...(creationId && { _id: creationId, manualCreationDigest: digest }),
        department,
        code,
        assetProfile: { typeCode, revision: 0, changes: initialFacts.length ? [{
          source: 'Khai báo khi tạo hồ sơ', username: req.user.username, assessment: 'REPORTED', recordedAt,
          observedOn: recordedAt.toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }), fields: initialFacts,
        }] : [] },
        purchaseYear: payload.purchaseYear ?? null,
        price: payload.price ?? null,
        status: payload.status ?? null,
        condition: payload.condition ?? null,
      });
      await created.save({ session });
      await registerAdditionsFor2026([created], session, recordedAt);
      await audit({
        action: 'TẠO MỚI',
        entity: 'Thiết bị',
        entityId: created.code,
        user: req.user.username,
        details: `Tạo tài sản: ${created.name}`,
      });
      return created;
    });
    const result = equipment.toObject();
    delete result.manualCreationDigest;
    res.status(201).json(result);
  } catch (error) {
    if (error.code === 11000 && await replay()) return;
    next(error);
  }
});

// POST /api/equipments/bulk
router.post('/bulk', authMiddleware, requireHcth, validateBody(equipmentImportRequestSchema), async (req, res, next) => {
  try {
    const { items, importId } = Array.isArray(req.body) ? { items: req.body } : req.body;
    const duplicateGroups = findDuplicateEquipmentCodes(items);
    if (duplicateGroups.length > 0) {
      return res.status(409).json({
        message: `File nhập có mã tài sản trùng: ${summarizeCodeConflicts(duplicateGroups).join(', ')}. Chưa ghi dòng nào.`,
      });
    }
    const inserted = await withTransactionalAudit(async ({ session, audit }) => {
      const records = await prepareEquipmentImport(items, importId, session);
      const created = await Equipment.insertMany(records, { ordered: true, session });
      await registerAdditionsFor2026(created, session);
      await audit({
        action: 'NHẬP KHO',
        entity: 'Thiết bị',
        entityId: 'N/A',
        user: req.user.username,
        details: `Nhập hàng loạt ${created.length} thiết bị từ Excel`,
      });
      return created;
    });
    res.status(201).json({ message: `Đã nhập thành công ${inserted.length} thiết bị`, count: inserted.length });
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
    if (error.code === 11000 && error.keyPattern?._id) {
      return res.status(409).json({ message: 'Thiết bị vừa được đăng ký trong một lần nhập khác. Chưa ghi thêm dòng nào.' });
    }
    next(error);
  }
});

// DELETE /api/equipments/:code
router.delete('/:code', authMiddleware, requireHcth, async (req, res, next) => {
  try {
    const current = await Equipment.findOne({ ...equipmentTagFilter(req.params.code), archivedAt: null });
    if (!current) return res.status(404).json({ message: 'Không tìm thấy thiết bị' });
    if (current.status !== 'Thanh lý') {
      return res.status(400).json({ message: 'Chỉ được lưu trữ hồ sơ tài sản sau khi hoàn tất thanh lý.' });
    }
    const result = await withTransactionalAudit(async ({ session, audit }) => {
      const archived = await Equipment.findOneAndUpdate(
        {
          _id: current._id,
          status: 'Thanh lý',
          archivedAt: null,
          ...unreservedEquipmentFilter(),
        },
        { archivedAt: new Date(), archivedBy: req.user.username, archiveReason: String(req.query.reason || 'Lưu trữ hồ sơ sau thanh lý') },
        { returnDocument: 'after', session },
      );
      if (!archived) {
        throw Object.assign(new Error('Không tìm thấy thiết bị hoặc tài sản đang thuộc quy trình khác.'), { statusCode: 409 });
      }
      await audit({
        action: 'LƯU TRỮ',
        entity: 'Thiết bị',
        entityId: req.params.code,
        user: req.user.username,
        details: `Lưu trữ hồ sơ tài sản sau thanh lý: ${archived.name}`,
      });
      return archived;
    });
    res.json({ message: 'Đã chuyển hồ sơ tài sản vào kho lưu trữ' });
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
    next(error);
  }
});

// PUT /api/equipments/:code
router.put('/:code', authMiddleware, requireHcth, validateBody(updateEquipmentSchema), async (req, res, next) => {
  try {
    if (Object.keys(req.body).length === 0) {
      return res.status(400).json({ message: 'Không có dữ liệu cập nhật' });
    }
    if (['Đang sửa chữa', 'Thanh lý'].includes(req.body.status)) {
      return res.status(400).json({
        message: 'Trạng thái Đang sửa chữa/Thanh lý chỉ được cập nhật qua hồ sơ nghiệp vụ tương ứng.',
      });
    }
    const current = await Equipment.findOne({ ...equipmentTagFilter(req.params.code), archivedAt: null });
    if (!current) return res.status(404).json({ message: 'Không tìm thấy thiết bị' });
    if (current.status === 'Thanh lý') {
      return res.status(409).json({ message: 'Tài sản đã thanh lý không còn được chỉnh sửa qua danh mục hoạt động.' });
    }
    if (current.status === 'Đang sửa chữa' && req.body.status !== undefined) {
      return res.status(409).json({
        message: 'Tài sản đang sửa chữa chỉ được đổi trạng thái khi hoàn tất và nghiệm thu phiếu sửa chữa.',
      });
    }
    if (req.body.department && req.body.department !== current.department) {
      return res.status(409).json({ message: 'Hãy lập phiếu điều chuyển để thay đổi đơn vị quản lý.' });
    }
    const { department: _department, ...fields } = req.body;
    const changedProfileFields = rootFields.filter(key => Object.hasOwn(fields, key));
    const update = { $set: fields };
    const revision = current.assetProfile?.revision || 0;
    let profileFilter = {};
    if (changedProfileFields.length) {
      profileFilter = revision ? { 'assetProfile.revision': revision } : {
        $or: [{ 'assetProfile.revision': 0 }, { 'assetProfile.revision': null }],
      };
      update.$inc = { 'assetProfile.revision': 1 };
      const now = new Date();
      update.$push = { 'assetProfile.changes': {
        recordedAt: now, observedOn: now.toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }),
        username: req.user.username, source: 'Cập nhật danh mục', assessment: 'REPORTED',
        fields: changedProfileFields.map(key => ({ key, before: String(current[key] ?? ''), after: String(fields[key] ?? '') })),
      } };
    }
    const equipment = await withTransactionalAudit(async ({ session, audit }) => {
      const updated = await Equipment.findOneAndUpdate(
        {
          _id: current._id,
          archivedAt: null,
          status: current.status,
          $and: [profileFilter, fields.status !== undefined ? unreservedEquipmentFilter() : {}],
        },
        update,
        { returnDocument: 'after', runValidators: true, session },
      );
      if (!updated) {
        throw Object.assign(
          new Error('Tài sản vừa thay đổi, đang thuộc quy trình nghiệp vụ hoặc đã thanh lý; vui lòng tải lại.'),
          { statusCode: 409 },
        );
      }
      await audit({
        action: 'CẬP NHẬT',
        entity: 'Thiết bị',
        entityId: req.params.code,
        user: req.user.username,
        details: `Cập nhật thông tin tài sản: ${updated.name}`,
      });
      return updated;
    });
    res.json(equipment);
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
    next(error);
  }
});

// Retained only to fail old clients explicitly. Maintenance history must be
// produced by the approved plan -> notice -> acceptance workflow.
router.post('/:code/maintenance', authMiddleware, requireHcth, (req, res) => {
  return res.status(410).json({
    message: 'Không còn cho phép ghi bảo dưỡng trực tiếp. Hãy hoàn tất trong quy trình Kế hoạch bảo dưỡng và nghiệm thu.',
  });
});

export default router;
