import { Router } from 'express';
import crypto from 'crypto';
import InventoryAudit from '../models/InventoryAudit.js';
import DisposalRequest from '../models/DisposalRequest.js';
import Equipment from '../models/Equipment.js';
import RepairRequest from '../models/RepairRequest.js';
import MaintenancePlan from '../models/MaintenancePlan.js';
import { authMiddleware } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { createDisposalRequestSchema, createInventoryAuditSchema, updateDisposalRequestSchema } from '../helpers/schemas.js';
import { completeInventoryAuditSchema, updateInventoryItemResultSchema } from '../helpers/inventorySchemas.js';
import { assertInventoryResultMatchesEquipment, inventoryRevisionFilter } from '../helpers/inventoryResults.js';
import { departmentScopedQuery, forbid, isApprover, isHcth, requireHcth } from '../helpers/accessControl.js';
import { canApproveWorkflow, requireWorkflowApprover } from '../helpers/workflowApproval.js';
import { withTransactionalAudit } from '../helpers/transactionalAudit.js';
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
const requireDisposalApprover = requireWorkflowApprover('DISPOSAL');
const ACTIVE_REPAIR_STATUSES = ['Chờ duyệt', 'Đã tiếp nhận', 'TGĐ phê duyệt', 'Đang sửa chữa'];

function workflowError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function guardDisposalApprover(req, res, next) {
  if (!isApprover(req.user)) return next();
  return requireDisposalApprover(req, res, next);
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
        status: { $ne: 'Đã thực hiện' },
        ...equipmentReferenceFilter(equipment),
      },
    },
  }).session(session);
  return repair ? 'sửa chữa' : maintenance ? 'bảo dưỡng' : null;
}

router.get('/audits', authMiddleware, async (req, res, next) => {
  try {
    const audits = await InventoryAudit.find(departmentScopedQuery(req.user)).sort({ createdAt: -1 });
    res.json(audits);
  } catch (error) {
    next(error);
  }
});

router.post('/audits', authMiddleware, requireHcth, validateBody(createInventoryAuditSchema), async (req, res, next) => {
  try {
    const equipmentCodes = req.body.items.map((item) => item.equipmentCode);
    if (new Set(equipmentCodes).size !== equipmentCodes.length) {
      return res.status(400).json({ message: 'Một tài sản không được lặp trong cùng biên bản kiểm kê.' });
    }
    const equipments = await Equipment.find({
      code: { $in: equipmentCodes },
      archivedAt: null,
      status: { $ne: 'Thanh lý' },
    });
    if (equipments.length !== equipmentCodes.length) {
      return res.status(400).json({ message: 'Biên bản chỉ được chứa tài sản đang hoạt động trong danh mục.' });
    }
    const equipmentByCode = new Map(equipments.map((equipment) => [equipment.code, equipment]));
    const canonicalItems = req.body.items.map((item) => {
      const equipment = equipmentByCode.get(item.equipmentCode);
      return {
        ...item,
        equipmentName: equipment.name,
        department: equipment.department,
      };
    });
    const audit = await withTransactionalAudit(async ({ session, audit: enqueueAudit }) => {
      const created = new InventoryAudit({
        ...req.body,
        items: canonicalItems,
        department: req.body.department || req.user.department,
        createdBy: req.user.username,
        status: 'Đang kiểm kê',
      });
      await created.save({ session });
      await enqueueAudit({
        action: 'TẠO MỚI',
        entity: 'Biên bản kiểm kê',
        entityId: created._id.toString(),
        user: req.user.username,
        details: `Lập kiểm kê: ${created.title}`,
      });
      return created;
    });
    res.status(201).json(audit);
  } catch (error) {
    next(error);
  }
});

router.patch('/audits/:id/items/:equipmentCode', authMiddleware, requireHcth, validateBody(updateInventoryItemResultSchema), async (req, res, next) => {
  try {
    const equipmentCode = String(req.params.equipmentCode || '').trim();
    if (!equipmentCode || equipmentCode.length > 200) {
      return res.status(400).json({ message: 'Mã tài sản không hợp lệ.' });
    }

    const audit = await InventoryAudit.findById(req.params.id).select('+completionToken');
    if (!audit) return res.status(404).json({ message: 'Không tìm thấy kiểm kê' });
    if (audit.status !== 'Đang kiểm kê') {
      return res.status(400).json({ message: 'Biên bản kiểm kê đã hoàn tất, không thể sửa kết quả.' });
    }
    if (audit.completionToken) {
      return res.status(409).json({ message: 'Biên bản đang được hoàn tất; vui lòng tải lại.' });
    }
    const item = audit.items.find((candidate) => candidate.equipmentCode === equipmentCode);
    if (!item) return res.status(404).json({ message: 'Tài sản không có trong biên bản kiểm kê.' });

    const result = await withTransactionalAudit(async ({ session, audit: enqueueAudit }) => {
      const equipment = await Equipment.findOne({ code: equipmentCode, archivedAt: null }).session(session);
      assertInventoryResultMatchesEquipment(item, equipment, req.body.actualStatus);
      if (equipment.history.some((event) => event.sourceId === `inventory:${audit._id}`)) {
        throw workflowError(409, 'Kết quả của tài sản này đã được áp dụng khi hoàn tất trước đó; không thể sửa lại trong biên bản.');
      }
      const updated = await InventoryAudit.findOneAndUpdate(
        {
          _id: audit._id,
          status: 'Đang kiểm kê',
          completionToken: { $exists: false },
          'items.equipmentCode': equipmentCode,
          ...inventoryRevisionFilter(req.body.expectedRevision),
        },
        {
          $set: {
            'items.$[item].equipmentName': equipment.name,
            'items.$[item].department': equipment.department,
            'items.$[item].actualStatus': req.body.actualStatus,
            'items.$[item].condition': req.body.condition,
            'items.$[item].note': req.body.note || '',
            'items.$[item].recommendation': req.body.recommendation,
          },
          $inc: { revision: 1 },
        },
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
        details: `Cập nhật kết quả kiểm kê ${equipmentCode}: ${req.body.actualStatus}, đề xuất ${req.body.recommendation}`,
      });
      return updated;
    });
    return res.json(result);
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
    return next(error);
  }
});

router.put('/audits/:id', authMiddleware, requireHcth, validateBody(completeInventoryAuditSchema), async (req, res, next) => {
  try {
    let result;
    await withTransactionalAudit(async ({ session, audit: enqueueAudit }) => {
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

      if (audit.items.some((item) => item.actualStatus === 'Thanh lý')) {
        throw workflowError(400, 'Kiểm kê chỉ được đề xuất thanh lý; trạng thái Thanh lý phải đi qua hồ sơ và phê duyệt riêng.');
      }
      const equipmentCodes = audit.items.map((item) => item.equipmentCode);
      if (new Set(equipmentCodes).size !== equipmentCodes.length) {
        throw workflowError(400, 'Một tài sản không được lặp trong cùng biên bản kiểm kê.');
      }
      const equipments = await Equipment.find({
        code: { $in: equipmentCodes },
        archivedAt: null,
        status: { $ne: 'Thanh lý' },
      }).session(session);
      if (equipments.length !== equipmentCodes.length) {
        throw workflowError(409, 'Có tài sản đã thanh lý/lưu trữ; không thể hoàn tất biên bản kiểm kê.');
      }
      const equipmentByCode = new Map(equipments.map((equipment) => [equipment.code, equipment]));
      const sourceId = `inventory:${audit._id}`;

      for (const item of audit.items) {
        const equipment = equipmentByCode.get(item.equipmentCode);
        assertInventoryResultMatchesEquipment(item, equipment);
        if (equipment.history.some((event) => event.sourceId === sourceId)) continue;

        const setFields = { status: item.actualStatus };
        if (item.condition !== undefined) setFields.condition = item.condition;
        const updatedEquipment = await Equipment.findOneAndUpdate(
          {
            _id: equipment._id,
            archivedAt: null,
            status: equipment.status,
            'history.sourceId': { $ne: sourceId },
            ...unreservedEquipmentFilter(),
          },
          {
            $set: setFields,
            $push: {
              history: {
                date: new Date(),
                type: 'Kiểm kê',
                sourceId,
                description: `Kiểm kê ${audit.period}: ${item.note || item.actualStatus}. Khuyến nghị: ${item.recommendation}`,
              },
            },
          },
          { returnDocument: 'after', runValidators: true, session },
        );
        if (!updatedEquipment) {
          const alreadyApplied = await Equipment.exists({
            _id: equipment._id,
            archivedAt: null,
            status: { $ne: 'Thanh lý' },
            'history.sourceId': sourceId,
          }).session(session);
          if (!alreadyApplied) {
            throw workflowError(409, `Tài sản ${item.equipmentCode} vừa thay đổi; vui lòng tải lại.`);
          }
        }
      }

      result = await InventoryAudit.findOneAndUpdate(
        {
          _id: audit._id,
          status: 'Đang kiểm kê',
          completionToken,
          ...inventoryRevisionFilter(req.body.expectedRevision),
        },
        {
          $set: { status: 'Hoàn tất', completedDate: new Date() },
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
    res.json(result);
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
    next(error);
  }
});

router.get('/disposals', authMiddleware, async (req, res, next) => {
  try {
    const disposals = await DisposalRequest.find(departmentScopedQuery(req.user)).sort({ createdAt: -1 });
    res.json(disposals);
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

router.put('/disposals/:id', authMiddleware, validateBody(updateDisposalRequestSchema), guardDisposalApprover, async (req, res, next) => {
  try {
    if (!isHcth(req.user) && !isApprover(req.user)) return forbid(res);
    let result;
    await withTransactionalAudit(async ({ session, audit }) => {
      const disposal = await DisposalRequest.findById(req.params.id).session(session);
      if (!disposal) throw workflowError(404, 'Không tìm thấy hồ sơ thanh lý');
      if (isApprover(req.user) && !(await canApproveWorkflow(req.user, 'DISPOSAL', { session }))) {
        throw workflowError(403, 'Phó Tổng giám đốc chưa có ủy quyền thanh lý còn hiệu lực.');
      }
      if (isApprover(req.user) && disposal.status !== 'Chờ duyệt') {
        throw workflowError(400, 'Hồ sơ này không còn ở trạng thái chờ duyệt.');
      }
      if (isApprover(req.user) && !['TGĐ phê duyệt', 'Từ chối'].includes(req.body.status)) {
        throw workflowError(403, 'Lãnh đạo chỉ được phê duyệt hoặc từ chối.');
      }
      if (isHcth(req.user) && req.body.status !== 'Đã thanh lý') {
        throw workflowError(403, 'HCTH chỉ được xác nhận đã thanh lý.');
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
      if (isApprover(req.user) && req.body.status === 'TGĐ phê duyệt') {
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
