import { Router } from 'express';
import crypto from 'crypto';
import InventoryAudit from '../models/InventoryAudit.js';
import DisposalRequest from '../models/DisposalRequest.js';
import Equipment from '../models/Equipment.js';
import RepairRequest from '../models/RepairRequest.js';
import MaintenancePlan from '../models/MaintenancePlan.js';
import User from '../models/User.js';
import { CLOSED_MAINTENANCE_ITEMS } from '../helpers/maintenanceStatus.js';
import { authMiddleware } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { createDisposalRequestSchema, createInventoryAuditSchema, updateDisposalRequestSchema } from '../helpers/schemas.js';
import { assignInventoryCountersSchema, completeInventoryAuditSchema, inventoryExtraSchema, inventoryInspectorCorrectionSchema, inventoryRevisionSchema, updateInventoryItemResultSchema } from '../helpers/inventorySchemas.js';
import { hasVerifiedObservation, inventoryBookValues, inventoryReconciliationNote, inventoryRevisionFilter, missingInventoryInspectors } from '../helpers/inventoryResults.js';
import { inventoryCreationIdentity, normalizedInventoryPeriod } from '../helpers/inventoryCreation.js';
import { inventoryAttribution, inventoryCandidateFilter, inventoryCounterWriteScope, inventoryReadScope, inventoryReportView, lockInventoryActor } from '../helpers/inventoryAccess.js';
import { FLAT_DEPARTMENTS } from '../helpers/departments.js';
import { quantityLineViews, reopenLinkedQuantity } from '../helpers/inventoryQuantities.js';
import { departmentScopedQuery, forbid, isHcth, requireHcth } from '../helpers/accessControl.js';
import { canApproveWorkflow } from '../helpers/workflowApproval.js';
import { withTransactionalAudit } from '../helpers/transactionalAudit.js';
import { archivedRecordView, custodyReadScope } from '../helpers/inventoryCustody.js';
import { registerCustodyRoutes } from './inventoryCustody.js';
import { registerInventoryQuantityRoutes } from './inventoryQuantityRoutes.js';
import { registerInventoryProductRoutes } from './inventoryProductRoutes.js';
import { inventoryProductGroups } from '../helpers/inventoryProductGroups.js';
import { addRetentionYears } from '../helpers/procurementNotice.js';
import {
  EQUIPMENT_WORKFLOW_TYPES,
  disposalEquipmentLockId,
  equipmentReferenceFilter,
  releaseEquipmentReservation,
  reservationOwnerFilter,
  reserveEquipment,
  unreservedEquipmentFilter,
  workflowConflictError,
} from '../helpers/equipmentWorkflowReservation.js';

const router = Router();
registerInventoryQuantityRoutes(router);
registerInventoryProductRoutes(router);
registerCustodyRoutes(router, '/audits', InventoryAudit, 'Hoàn tất', 5, 'Biên bản kiểm kê');
registerCustodyRoutes(router, '/disposals', DisposalRequest, 'Đã thanh lý', 10, 'Hồ sơ thanh lý');
const ACTIVE_REPAIR_STATUSES = ['Chờ duyệt', 'Đã tiếp nhận', 'TGĐ phê duyệt', 'Đang sửa chữa'];

function workflowError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function inaccessibleCount(user) {
  return isHcth(user)
    ? workflowError(404, 'Không tìm thấy biên bản kiểm kê.')
    : workflowError(403, 'Bạn chưa được phân công ghi kết quả trên biên bản này.');
}

function inspectorAuditDetail(name, previousName) {
  if (!name) return '';
  if (previousName && previousName !== name) return ` Người kiểm kê: ${previousName} → ${name}.`;
  return ` Người kiểm kê: ${name}.`;
}

async function findActiveEquipmentWorkflow(equipment, session) {
  // MongoDB transactions do not support parallel operations on one session.
  const repair = await RepairRequest.exists({
    archivedAt: null,
    status: { $in: ACTIVE_REPAIR_STATUSES },
    ...equipmentReferenceFilter(equipment),
  }).session(session);
  const maintenance = repair ? null : await MaintenancePlan.exists({
    archivedAt: null,
    status: { $in: ['Đang lập', 'Chờ duyệt', 'TGĐ phê duyệt'] },
    items: {
      $elemMatch: {
        status: { $nin: CLOSED_MAINTENANCE_ITEMS },
        ...equipmentReferenceFilter(equipment),
      },
    },
  }).session(session);
  return repair ? 'sửa chữa' : maintenance ? 'bảo dưỡng' : null;
}

router.get('/audits', authMiddleware, async (req, res, next) => {
  try {
    const audits = await InventoryAudit.find(inventoryReadScope(req.user)).select('+completionToken').sort({ createdAt: -1 }).lean();
    res.json(audits.map(row => inventoryReportView(row, req.user)));
  } catch (error) {
    next(error);
  }
});

router.get('/audits/:id', authMiddleware, async (req, res, next) => {
  try {
    const report = await InventoryAudit.findOne({ _id: req.params.id, ...inventoryReadScope(req.user) }).select('+completionToken').lean();
    if (!report) throw workflowError(404, 'Không tìm thấy biên bản kiểm kê.');
    res.json(inventoryReportView(report, req.user));
  } catch (error) { next(error); }
});

router.get('/counters', authMiddleware, requireHcth, async (req, res, next) => {
  try {
    const candidates = await User.find(inventoryCandidateFilter)
      .select('username fullName department inventoryIdentityVersion').sort({ department: 1, fullName: 1, username: 1 }).lean();
    res.json(candidates.map(({ inventoryIdentityVersion, ...person }) => ({ ...person, identityVersion: inventoryIdentityVersion ?? 0 })));
  } catch (error) { next(error); }
});

router.put('/audits/:id/counters', authMiddleware, requireHcth, validateBody(assignInventoryCountersSchema), async (req, res, next) => {
  try {
    const { counters: selected, expectedRevision, reason } = req.body;
    const expectedVersions = new Map(selected.map(person => [person.userId, person.identityVersion]));
    const counterIds = [...expectedVersions.keys()];
    const updated = await withTransactionalAudit(async ({ session, audit }) => {
      await lockInventoryActor(req.user, session);
      const openRevision = {
        _id: req.params.id, status: 'Đang kiểm kê', completionToken: { $exists: false },
        ...inventoryRevisionFilter(expectedRevision),
      };
      const before = await InventoryAudit.findOne(openRevision).select('counters').session(session).lean();
      if (!before) throw workflowError(409, 'Biên bản đã chốt hoặc vừa thay đổi. Vui lòng tải lại trước khi phân công.');
      const users = await User.find({
        _id: { $in: counterIds }, ...inventoryCandidateFilter,
      }).select('username fullName department inventoryIdentityVersion').sort({ _id: 1 }).session(session).lean();
      if (users.length !== counterIds.length) throw workflowError(409, 'Danh sách người đủ điều kiện kiểm đếm đã thay đổi. Tải lại và đối chiếu phân công.');
      const counters = users.map(({ _id: userId, username, fullName, department, inventoryIdentityVersion }) => {
        const identityVersion = inventoryIdentityVersion ?? 0;
        if (expectedVersions.get(String(userId)) !== identityVersion) {
          throw workflowError(409, 'Thông tin tài khoản kiểm đếm vừa thay đổi. Tải lại và xác nhận người được phân công.');
        }
        return { userId, username, fullName, department, identityVersion };
      });
      if (counters.length) {
        // A concurrent account handover must serialize with the assignment of this exact identity.
        await User.updateMany({ _id: { $in: counterIds } }, { $inc: { approvalAuthorityRevision: 1 } }, { session, timestamps: false });
      }
      const report = await InventoryAudit.findOneAndUpdate(openRevision, { $set: { counters }, $inc: { revision: 1 } },
        { session, runValidators: true, returnDocument: 'after' }).lean();
      if (!report) throw workflowError(409, 'Biên bản vừa thay đổi; vui lòng tải lại.');
      const describe = list => (list || []).map(counter =>
        `${counter.fullName} - ${counter.username} (${counter.userId}, ${counter.department}, phiên bản định danh ${counter.identityVersion ?? 'chưa ghi'})`
      ).join(', ') || 'chưa phân công';
      await audit({
        action: 'CẬP NHẬT', entity: 'Biên bản kiểm kê', entityId: String(report._id), user: req.user.username,
        details: `Phân công người kiểm đếm. Trước: ${describe(before.counters)}. Sau: ${describe(counters)}.\nCăn cứ: ${reason}`,
      });
      return report;
    });
    res.json(inventoryReportView(updated, req.user));
  } catch (error) { next(error); }
});

router.post('/audits', authMiddleware, requireHcth, validateBody(createInventoryAuditSchema), async (req, res, next) => {
  try {
    const equipmentCodes = req.body.items?.map((item) => item.equipmentCode);
    if (equipmentCodes && new Set(equipmentCodes).size !== equipmentCodes.length) {
      return res.status(400).json({ message: 'Một tài sản không được lặp trong cùng biên bản kiểm kê.' });
    }
    const department = req.body.department || req.user.department;
    const { period, recountOf, reviewedPreviousReports } = req.body;
    const scope = equipmentCodes ? 'selection' : 'department';
    const selectedCodes = equipmentCodes && new Set(equipmentCodes);
    const matchesSelection = report => !selectedCodes || (report.items?.length === selectedCodes.size
      && report.items.every(item => item.department === department && selectedCodes.has(item.equipmentCode)));
    const identity = inventoryCreationIdentity(department, period, equipmentCodes, recountOf);
    const existing = await InventoryAudit.findById(identity.id).lean();
    if (existing) {
      if (existing.creationKey !== identity.digest) throw workflowError(409, 'Định danh trùng với hồ sơ khác; cần đối chiếu trước khi lập.');
      return res.json({ ...inventoryReportView(existing, req.user), creationOutcome: 'existing' });
    }
    if (recountOf) {
      const previous = await InventoryAudit.findById(recountOf).select('department period status creationScope items.equipmentCode items.department').lean();
      if (!previous || previous.department !== department || normalizedInventoryPeriod(previous.period) !== normalizedInventoryPeriod(period)
        || previous.creationScope !== scope || previous.status !== 'Hoàn tất' || !matchesSelection(previous)) {
        throw workflowError(409, 'Cần chọn biên bản đã chốt đúng đơn vị, kỳ và phạm vi để kiểm kê lại.');
      }
    } else if (!reviewedPreviousReports) {
      // Older reports do not distinguish a selected list from a full
      // department snapshot. Offer those records before starting a new count.
      const unmarked = await InventoryAudit.find({ department, creationScope: { $exists: false } })
        .select(selectedCodes ? 'period items.department items.equipmentCode' : 'period').lean();
      if (unmarked.some(old => normalizedInventoryPeriod(old.period) === normalizedInventoryPeriod(period) && matchesSelection(old))) {
        return res.status(409).json({ code: 'INVENTORY_PREVIOUS_REPORTS', message: 'Kỳ này có biên bản cũ. Mở biên bản đã có hoặc xác nhận lập riêng sau khi kiểm tra phạm vi.' });
      }
    }
    let audit;
    try {
      audit = await withTransactionalAudit(async ({ session, audit: enqueueAudit }) => {
        await lockInventoryActor(req.user, session);
        const assets = await Equipment.find({
          department, archivedAt: null, status: { $ne: 'Thanh lý' },
          ...(equipmentCodes && { code: { $in: equipmentCodes } }),
        }).select('code name specs department status condition updatedAt').sort({ code: 1 }).session(session).lean();
        if (equipmentCodes ? assets.length !== equipmentCodes.length : !assets.length && !FLAT_DEPARTMENTS.includes(department)) {
          throw workflowError(400, 'Cần chọn tài sản đang hoạt động thuộc đúng đơn vị kiểm kê.');
        }
        const created = new InventoryAudit({
          _id: identity.id,
          creationKey: identity.digest,
          creationScope: scope,
          recountOf,
          title: req.body.title,
          period: req.body.period,
          department,
          inventoryVersion: 2,
          extras: [],
          items: assets.map((asset) => ({
            equipmentCode: asset.code,
            equipmentName: asset.name,
            ...(asset.specs && { specs: asset.specs }),
            department,
            ...inventoryBookValues(asset),
            presence: 'unchecked',
          })),
          createdBy: req.user.username,
          status: 'Đang kiểm kê',
        });
        await created.save({ session });
        await enqueueAudit({
          action: 'TẠO MỚI',
          entity: 'Biên bản kiểm kê',
          entityId: created._id.toString(),
          user: req.user.username,
          details: recountOf ? `Kiểm kê lại biên bản ${recountOf}: ${created.title}` : `Lập kiểm kê: ${created.title}`,
        });
        return created;
      });
    } catch (error) {
      if (error.code !== 11000) throw error;
      const winner = await InventoryAudit.findById(identity.id).lean();
      if (winner?.creationKey !== identity.digest) throw error;
      return res.json({ ...inventoryReportView(winner, req.user), creationOutcome: 'existing' });
    }
    res.status(201).json({ ...inventoryReportView(audit.toObject(), req.user), creationOutcome: 'created' });
  } catch (error) {
    next(error);
  }
});

router.patch('/audits/:id/items/:equipmentCode', authMiddleware, validateBody(updateInventoryItemResultSchema), async (req, res, next) => {
  try {
    const equipmentCode = String(req.params.equipmentCode || '').trim();
    if (!equipmentCode || equipmentCode.length > 200) {
      return res.status(400).json({ message: 'Mã tài sản không hợp lệ.' });
    }

    const writer = inventoryCounterWriteScope(req.user);
    const result = await withTransactionalAudit(async ({ session, audit: enqueueAudit }) => {
      await lockInventoryActor(req.user, session);
      const audit = await InventoryAudit.findOne({ _id: req.params.id, ...writer }).select({
        status: 1, inventoryVersion: 1, completionToken: 1, quantityLines: 1, productCounts: 1, items: { $elemMatch: { equipmentCode } },
      }).session(session).lean();
      if (!audit) throw inaccessibleCount(req.user);
      if (audit.status !== 'Đang kiểm kê') throw workflowError(400, 'Biên bản kiểm kê đã hoàn tất, không thể sửa kết quả.');
      if (audit.completionToken) throw workflowError(409, 'Biên bản đang được hoàn tất; vui lòng tải lại.');
      const item = audit.items?.[0];
      if (!item) throw workflowError(404, 'Tài sản không có trong biên bản kiểm kê.');
      if (audit.productCounts?.some(count => count.equipmentCodes.includes(equipmentCode))) {
        throw workflowError(409, 'Tài sản thuộc nhóm đã ghi số lượng. Hãy bỏ kết quả nhóm trước khi sửa theo mã.');
      }
      const observation = {
        presence: req.body.presence,
        ...inventoryAttribution(req.user, req.body.inspectorName),
        note: req.body.note || '',
      };
      // Open reports created before version 2 have no reliable checked flag
      // or book baseline. Capture an identifiable baseline only on re-count.
      if (!audit.inventoryVersion && !item.equipmentId) {
        const asset = await Equipment.findOne({ code: equipmentCode, department: item.department, archivedAt: null })
          .select('status condition updatedAt').session(session).lean();
        if (asset) Object.assign(observation, inventoryBookValues(asset));
      }
      const prefix = 'items.$[item].';
      const set = Object.fromEntries(Object.entries(observation).map(([key, value]) => [prefix + key, value]));
      const unset = {};
      for (const field of ['actualStatus', 'condition', 'recommendation']) {
        if (req.body.presence === 'found') set[prefix + field] = req.body[field];
        else unset[prefix + field] = 1;
      }
      const update = {
        $set: set,
        ...(req.body.presence === 'missing' && { $unset: unset }),
        $inc: { revision: 1 },
      };
      const reopened = reopenLinkedQuantity(update, audit.quantityLines, 'equipmentCodes', equipmentCode);
      const updated = await InventoryAudit.findOneAndUpdate(
        {
          _id: audit._id,
          ...writer,
          status: 'Đang kiểm kê',
          completionToken: { $exists: false },
          'items.equipmentCode': equipmentCode,
          ...inventoryRevisionFilter(req.body.expectedRevision),
        },
        update,
        {
          returnDocument: 'after',
          runValidators: true,
          arrayFilters: [{ 'item.equipmentCode': equipmentCode }],
          session,
        },
      );
      if (!updated) throw workflowError(409, 'Biên bản vừa được người khác cập nhật; vui lòng tải lại trước khi lưu.');
      await enqueueAudit({
        action: 'CẬP NHẬT',
        entity: 'Biên bản kiểm kê',
        entityId: updated._id.toString(),
        user: req.user.username,
        details: (req.body.presence === 'missing'
          ? `Kiểm kê ${equipmentCode}: không tìm thấy.`
          : `Kiểm kê ${equipmentCode}: đã thấy, ${req.body.actualStatus}, đề xuất ${req.body.recommendation}.`)
          + inspectorAuditDetail(observation.inspectorName, item.inspectorName) + reopened,
      });
      return updated;
    });
    return res.json(inventoryReportView(result.toObject(), req.user));
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
    return next(error);
  }
});

async function recordInventoryExtra(req, res, next) {
  try {
    const extraId = req.params.extraId;
    if (extraId && !/^[a-f\d]{24}$/i.test(extraId)) throw workflowError(400, 'Dòng phát hiện ngoài sổ không hợp lệ.');
    const remove = extraId && req.method === 'POST';
    const writer = inventoryCounterWriteScope(req.user);
    const result = await withTransactionalAudit(async ({ session, audit: enqueueAudit }) => {
      await lockInventoryActor(req.user, session);
      const report = await InventoryAudit.findOne({ _id: req.params.id, ...writer }).select('status items.equipmentCode extras quantityLines').session(session).lean();
      if (!report) throw inaccessibleCount(req.user);
      if (report.status !== 'Đang kiểm kê') throw workflowError(409, 'Biên bản đã chốt.');
      const existing = extraId && report.extras?.find((entry) => String(entry._id) === extraId);
      if (extraId && !existing) throw workflowError(404, 'Không tìm thấy dòng phát hiện ngoài sổ.');
      const { equipmentName, equipmentCode = '', note, expectedRevision } = req.body;
      const code = equipmentCode.toLowerCase();
      if (!remove && code && (report.items.some((row) => row.equipmentCode.toLowerCase() === code)
        || report.extras?.some((row) => String(row._id) !== extraId && row.equipmentCode?.toLowerCase() === code))) {
        throw workflowError(409, 'Mã này đã có trong biên bản; vui lòng đối chiếu dòng đã ghi.');
      }
      let update;
      if (remove) update = { $pull: { extras: { _id: existing._id } } };
      else {
        const entry = {
          equipmentName, equipmentCode, note,
          ...inventoryAttribution(req.user, req.body.inspectorName),
        };
        update = existing
          ? { $set: { 'extras.$[extra]': { ...entry, _id: existing._id } } }
          : { $push: { extras: entry } };
      }
      const reopened = existing ? reopenLinkedQuantity(update, report.quantityLines, 'extraIds', String(existing._id), remove) : '';
      const updated = await InventoryAudit.findOneAndUpdate({
        _id: report._id, ...writer, status: 'Đang kiểm kê', completionToken: { $exists: false },
        ...(existing && { 'extras._id': existing._id }),
        ...inventoryRevisionFilter(expectedRevision),
      }, { ...update, $inc: { revision: 1 } }, { returnDocument: 'after', session, runValidators: true,
        ...(existing && !remove && { arrayFilters: [{ 'extra._id': existing._id }] }),
      });
      if (!updated) throw workflowError(409, 'Biên bản đã chốt hoặc đã thay đổi; vui lòng tải lại.');
      const recorded = remove ? existing : (extraId ? updated.extras.id(extraId) : updated.extras.at(-1));
      await enqueueAudit({
        action: 'CẬP NHẬT', entity: 'Biên bản kiểm kê', entityId: String(updated._id),
        user: req.user.username,
        details: `${remove ? 'Xóa' : existing ? 'Sửa' : 'Ghi'} dòng ngoài sổ ${recorded._id}: ${recorded.equipmentName} ${recorded.equipmentCode || ''}`
          + inspectorAuditDetail(recorded.inspectorName, existing?.inspectorName) + reopened,
      });
      return updated;
    });
    res.status(extraId ? 200 : 201).json(inventoryReportView(result.toObject(), req.user));
  } catch (error) {
    next(error);
  }
}

router.post('/audits/:id/extras', authMiddleware, validateBody(inventoryExtraSchema), recordInventoryExtra);
router.patch('/audits/:id/extras/:extraId', authMiddleware, validateBody(inventoryExtraSchema), recordInventoryExtra);
router.post('/audits/:id/extras/:extraId/remove', authMiddleware, validateBody(inventoryRevisionSchema), recordInventoryExtra);

router.patch('/audits/:id/inspector', authMiddleware, requireHcth, validateBody(inventoryInspectorCorrectionSchema), async (req, res, next) => {
  try {
    const { expectedRevision, kind, key, inspectorName } = req.body;
    const updated = await withTransactionalAudit(async ({ session, audit }) => {
      await lockInventoryActor(req.user, session);
      const filter = { _id: req.params.id, status: 'Đang kiểm kê', completionToken: { $exists: false }, ...inventoryRevisionFilter(expectedRevision) };
      const report = await InventoryAudit.findOne(filter).session(session).lean();
      if (!report) throw workflowError(409, 'Biên bản đã chốt hoặc vừa thay đổi. Vui lòng tải lại.');
      const target = missingInventoryInspectors(report).find(row => row.kind === kind && row.key === key);
      if (!target) throw workflowError(409, 'Dòng đã chọn không có kết quả cần bổ sung tên người kiểm kê.');
      const saved = await InventoryAudit.findOneAndUpdate(filter, {
        $set: { [target.path]: inspectorName }, $inc: { revision: 1 },
      }, { session, runValidators: true, returnDocument: 'after' }).lean();
      if (!saved) throw workflowError(409, 'Biên bản vừa thay đổi. Vui lòng tải lại.');
      await audit({
        action: 'CẬP NHẬT', entity: 'Biên bản kiểm kê', entityId: String(saved._id), user: req.user.username,
        details: `Bổ sung người trực tiếp kiểm kê: ${inspectorName}. ${target.label} (${key}).`,
      });
      return saved;
    });
    res.json(inventoryReportView(updated, req.user));
  } catch (error) { next(error); }
});

router.put('/audits/:id', authMiddleware, requireHcth, validateBody(completeInventoryAuditSchema), async (req, res, next) => {
  try {
    let result;
    await withTransactionalAudit(async ({ session, audit: enqueueAudit }) => {
      await lockInventoryActor(req.user, session);
      const completionToken = crypto.randomUUID();
      const audit = await InventoryAudit.findOneAndUpdate(
        {
          _id: req.params.id,
          status: 'Đang kiểm kê',
          completionToken: { $exists: false },
          ...inventoryRevisionFilter(req.body.expectedRevision),
        },
        { $set: { completionToken } },
        { returnDocument: 'after', session },
      );
      if (!audit) {
        const existing = await InventoryAudit.findById(req.params.id).session(session);
        if (!existing) throw workflowError(404, 'Không tìm thấy kiểm kê');
        if (existing.status === 'Hoàn tất') {
          throw workflowError(400, 'Biên bản kiểm kê đã hoàn tất, không thể cập nhật lặp lại.');
        }
        throw workflowError(409, 'Biên bản vừa được người khác cập nhật hoặc đang hoàn tất; vui lòng tải lại.');
      }

      const snapshot = audit.toObject();
      const countedCodes = new Set(inventoryProductGroups(snapshot).filter(group => group.count).flatMap(group => group.equipmentCodes));
      const individualCodes = new Set(audit.items.filter(hasVerifiedObservation).map(item => item.equipmentCode));
      if (audit.items.some(item => !individualCodes.has(item.equipmentCode) && !countedCodes.has(item.equipmentCode))) {
        throw workflowError(409, 'Cần ghi nhận kết quả thực địa theo mã hoặc theo nhóm sản phẩm trước khi chốt biên bản.');
      }
      if (!audit.items.length && !audit.extras?.length && !audit.quantityLines?.length) {
        throw workflowError(409, 'Biên bản chưa có tài sản hoặc dòng đối chiếu để chốt.');
      }
      if (audit.quantityLines?.length && quantityLineViews(snapshot).some(line => !line.confirmed)) {
        throw workflowError(409, 'Cần xác nhận số lượng thực kiểm của từng dòng đối chiếu trước khi chốt biên bản.');
      }
      const gaps = missingInventoryInspectors(snapshot);
      if (gaps.length) {
        throw workflowError(409, `Cần bổ sung họ tên người trực tiếp kiểm kê cho ${gaps.length} dòng trước khi chốt biên bản. Dòng đầu tiên: ${gaps[0].label}.`);
      }
      const equipmentCodes = audit.items.map((item) => item.equipmentCode);
      if (new Set(equipmentCodes).size !== equipmentCodes.length) {
        throw workflowError(400, 'Một tài sản không được lặp trong cùng biên bản kiểm kê.');
      }
      const sourceId = `inventory:${audit._id}`;
      const equipments = individualCodes.size ? await Equipment.find({ code: { $in: [...individualCodes] } })
        .select({ code: 1, department: 1, status: 1, condition: 1, archivedAt: 1, workflowReservation: 1,
          updatedAt: 1, history: { $elemMatch: { sourceId } } }).session(session).lean() : [];
      const equipmentByCode = new Map(equipments.map((equipment) => [equipment.code, equipment]));
      const operations = [];
      const completedFields = { status: 'Hoàn tất', completedDate: new Date(), completedBy: req.user.username };
      completedFields.retentionUntil = addRetentionYears(completedFields.completedDate, 5);
      for (const [index, item] of audit.items.entries()) {
        // A product count is evidence of a quantity only, never of an individual asset's condition or presence.
        if (!individualCodes.has(item.equipmentCode)) continue;
        const equipment = equipmentByCode.get(item.equipmentCode);
        const exception = equipment?.history?.some((event) => event.sourceId === sourceId)
          ? 'Lịch sử đã ghi nhận biên bản này trước đó; đối chiếu kết quả đã lưu.'
          : inventoryReconciliationNote(item, equipment);
        if (exception) {
          completedFields[`items.${index}.reconciliationNote`] = exception;
          continue;
        }
        operations.push({ updateOne: {
          filter: {
            _id: equipment._id,
            archivedAt: null,
            status: equipment.status,
            department: item.department,
            'history.sourceId': { $ne: sourceId },
            ...unreservedEquipmentFilter(),
          },
          update: {
            $set: { status: item.actualStatus, condition: item.condition },
            $push: {
              history: {
                date: completedFields.completedDate,
                type: 'Kiểm kê',
                sourceId,
                description: `Kiểm kê ${audit.period}: ${item.note || item.actualStatus}. Khuyến nghị: ${item.recommendation}`,
              },
            },
          },
        } });
      }
      if (operations.length) {
        const written = await Equipment.bulkWrite(operations, { session, ordered: true });
        if (written.matchedCount !== operations.length) throw workflowError(409, 'Danh mục vừa thay đổi; vui lòng chốt lại biên bản.');
      }

      result = await InventoryAudit.findOneAndUpdate(
        {
          _id: audit._id,
          status: 'Đang kiểm kê',
          completionToken,
          ...inventoryRevisionFilter(req.body.expectedRevision),
        },
        {
          $set: completedFields,
          $unset: { completionToken: 1 },
          $inc: { revision: 1 },
        },
        { returnDocument: 'after', runValidators: true, session },
      );
      if (!result) throw workflowError(409, 'Biên bản vừa thay đổi; chưa thể hoàn tất. Vui lòng tải lại.');
      await enqueueAudit({
        action: 'CẬP NHẬT',
        entity: 'Biên bản kiểm kê',
        entityId: result._id.toString(),
        user: req.user.username,
        details: `Cập nhật kiểm kê: ${result.status}`,
      });
    });
    res.json(inventoryReportView(result.toObject(), req.user));
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
    next(error);
  }
});

router.get('/disposals', authMiddleware, async (req, res, next) => {
  try {
    const scope = custodyReadScope(req.user, departmentScopedQuery(req.user, 'DISPOSAL'), 'Đã thanh lý');
    const disposals = await DisposalRequest.find(scope).sort({ createdAt: -1 }).lean();
    res.json(disposals.map(row => archivedRecordView(row, req.user, 'Đã thanh lý', 10)));
  } catch (error) {
    next(error);
  }
});

router.post('/disposals', authMiddleware, requireHcth, validateBody(createDisposalRequestSchema), async (req, res, next) => {
  try {
    const disposal = await withTransactionalAudit(async ({ session, audit }) => {
      const equipment = await Equipment.findOne({
        ...(req.body.equipmentId ? { _id: req.body.equipmentId } : { code: req.body.equipmentCode }),
        archivedAt: null,
        status: { $ne: 'Thanh lý' },
      }).session(session);
      if (!equipment) throw workflowError(404, 'Không tìm thấy tài sản đang hoạt động trong danh mục.');
      const activeWorkflow = await findActiveEquipmentWorkflow(equipment, session);
      if (activeWorkflow) {
        throw workflowError(409, `Tài sản đang có hồ sơ ${activeWorkflow} chưa kết thúc; chưa thể lập hồ sơ thanh lý.`);
      }
      const activeDisposal = await DisposalRequest.exists({
        status: { $in: ['Chờ duyệt', 'TGĐ phê duyệt'] },
      ...equipmentReferenceFilter(equipment, { idFields: ['equipmentId', 'activeEquipmentId'] }),
      }).session(session);
      if (activeDisposal) throw workflowError(409, 'Tài sản đã có hồ sơ thanh lý đang xử lý.');
      const created = new DisposalRequest({
        equipmentId: equipment._id,
        activeEquipmentId: equipment._id,
        equipmentCode: equipment.code,
        equipmentName: equipment.name,
        department: equipment.department,
        reason: req.body.reason,
        note: req.body.note,
        requestedBy: req.user.username,
        status: 'Chờ duyệt',
      });
      const reserved = await reserveEquipment({
        equipmentId: equipment._id,
        code: equipment.code,
        department: equipment.department,
        owner: { type: EQUIPMENT_WORKFLOW_TYPES.DISPOSAL, workflowId: created._id },
        session,
      });
      if (!reserved) throw workflowConflictError();
      await created.save({ session });
      await audit({
        action: 'TẠO MỚI',
        entity: 'Hồ sơ thanh lý',
        entityId: created.equipmentCode,
        user: req.user.username,
        details: `Lập đề nghị thanh lý: ${created.equipmentName}`,
      });
      return created;
    });
    res.status(201).json(disposal);
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ message: 'Tài sản đã có hồ sơ thanh lý đang xử lý.' });
    next(error);
  }
});

router.put('/disposals/:id', authMiddleware, validateBody(updateDisposalRequestSchema), async (req, res, next) => {
  try {
    const decision = ['TGĐ phê duyệt', 'Từ chối'].includes(req.body.status);
    if (decision && !['DIRECTOR', 'DEPUTY_DIRECTOR'].includes(req.user.role)) return forbid(res);
    if (!decision && !isHcth(req.user)) return forbid(res);
    let result;
    await withTransactionalAudit(async ({ session, audit }) => {
      if (decision && !(await canApproveWorkflow(req.user, 'DISPOSAL', { session }))) {
        throw workflowError(403, 'Tài khoản chưa có thẩm quyền thanh lý còn hiệu lực.');
      }
      const disposal = await DisposalRequest.findById(req.params.id).session(session);
      if (!disposal) throw workflowError(404, 'Không tìm thấy hồ sơ thanh lý');
      if (decision && disposal.status !== 'Chờ duyệt') {
        throw workflowError(400, 'Hồ sơ này không còn ở trạng thái chờ duyệt.');
      }
      if (req.body.status === 'Đã thanh lý' && disposal.status !== 'TGĐ phê duyệt') {
        throw workflowError(400, 'Hồ sơ chưa được TGĐ phê duyệt.');
      }

      let equipment;
      const sourceId = `disposal:${disposal._id}`;
      if (['TGĐ phê duyệt', 'Đã thanh lý'].includes(req.body.status)) {
        // activeEquipmentId is the lock identity for an active disposal. It is
        // authoritative over a stale legacy equipmentId so approval/completion
        // cannot switch the workflow to another asset.
        const linkedEquipmentId = disposalEquipmentLockId(disposal);
        const equipmentLookup = linkedEquipmentId
          ? { _id: linkedEquipmentId }
          : equipmentReferenceFilter(
            { code: disposal.equipmentCode },
            { idFields: [], codeField: 'code' },
          );
        equipment = await Equipment.findOne({
          ...equipmentLookup,
          archivedAt: null,
        }).session(session);
        if (!equipment) throw workflowError(409, 'Tài sản không còn hoạt động hoặc đã được lưu trữ.');

        equipment = await reserveEquipment({
          equipmentId: equipment._id,
          code: equipment.code,
          department: equipment.department,
          owner: { type: EQUIPMENT_WORKFLOW_TYPES.DISPOSAL, workflowId: disposal._id },
          session,
        });
        if (!equipment) throw workflowConflictError();

        const alreadyApplied = equipment.status === 'Thanh lý'
          && equipment.history.some((event) => event.sourceId === sourceId);
        if (equipment.status === 'Thanh lý' && !alreadyApplied) {
          throw workflowError(409, 'Tài sản đã được thanh lý bởi hồ sơ khác.');
        }
        if (!alreadyApplied) {
          const activeWorkflow = await findActiveEquipmentWorkflow(equipment, session);
          if (activeWorkflow) {
            throw workflowError(409, `Tài sản đang có hồ sơ ${activeWorkflow} chưa kết thúc; chưa thể phê duyệt/hoàn tất thanh lý.`);
          }
        }
        disposal.equipmentId = equipment._id;
        disposal.equipmentCode = equipment.code;
        disposal.equipmentName = equipment.name;
        disposal.department = equipment.department;
      }

      disposal.status = req.body.status;
      disposal.note = req.body.note || disposal.note;
      if (req.body.status === 'TGĐ phê duyệt') {
        disposal.approvedBy = req.user.username;
        disposal.approvedDate = new Date();
      }
      if (req.body.status === 'Từ chối') {
        disposal.rejectionReason = req.body.rejectionReason;
        disposal.rejectedBy = req.user.username;
        disposal.rejectedDate = new Date();
        await releaseEquipmentReservation({
          equipmentId: disposalEquipmentLockId(disposal),
          owner: { type: EQUIPMENT_WORKFLOW_TYPES.DISPOSAL, workflowId: disposal._id },
          session,
        });
      }
      if (req.body.status === 'TGĐ phê duyệt') {
        const competingDisposal = await DisposalRequest.exists({
          _id: { $ne: disposal._id },
          status: { $in: ['Chờ duyệt', 'TGĐ phê duyệt'] },
          ...equipmentReferenceFilter(equipment, { idFields: ['equipmentId', 'activeEquipmentId'] }),
        }).session(session);
        if (competingDisposal) throw workflowError(409, 'Tài sản đang có một hồ sơ thanh lý khác được xử lý.');
        disposal.activeEquipmentId = equipment._id;
      }
      if (req.body.status === 'Từ chối') disposal.activeEquipmentId = undefined;
      if (req.body.status === 'Đã thanh lý') {
        disposal.completedBy = req.user.username;
        disposal.completedDate = new Date();
        disposal.retentionUntil = addRetentionYears(disposal.completedDate, 10);
        const alreadyApplied = equipment.status === 'Thanh lý'
          && equipment.history.some((event) => event.sourceId === sourceId);
        if (!alreadyApplied) {
          const updatedEquipment = await Equipment.findOneAndUpdate(
            {
              _id: equipment._id,
              archivedAt: null,
              status: { $ne: 'Thanh lý' },
              'history.sourceId': { $ne: sourceId },
              ...reservationOwnerFilter({
                type: EQUIPMENT_WORKFLOW_TYPES.DISPOSAL,
                workflowId: disposal._id,
              }),
            },
            {
              $set: { status: 'Thanh lý' },
              $unset: { workflowReservation: 1 },
              $push: {
                history: {
                  date: new Date(),
                  type: 'Thanh lý',
                  sourceId,
                  description: `Thanh lý theo hồ sơ: ${disposal.reason}`,
                },
              },
            },
            { returnDocument: 'after', runValidators: true, session },
          );
          if (!updatedEquipment) throw workflowError(409, 'Tài sản vừa thay đổi; vui lòng tải lại trước khi xác nhận thanh lý.');
        }
        disposal.activeEquipmentId = undefined;
      }
      await disposal.save({ session });
      result = disposal;
      await audit({
        action: result.status === 'Từ chối' ? 'TỪ CHỐI' : 'CẬP NHẬT',
        entity: 'Hồ sơ thanh lý',
        entityId: result.equipmentCode,
        user: req.user.username,
        details: `Cập nhật thanh lý: ${result.status}${result.rejectionReason ? `; lý do: ${result.rejectionReason}` : ''}`,
      });
    });
    res.json(result);
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
    if (error.code === 11000) return res.status(409).json({ message: 'Tài sản đã có hồ sơ thanh lý đang xử lý.' });
    next(error);
  }
});

export default router;
