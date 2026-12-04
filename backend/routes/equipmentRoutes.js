import { Router } from 'express';
import Equipment from '../models/Equipment.js';
import RepairRequest from '../models/RepairRequest.js';
import MaintenancePlan from '../models/MaintenancePlan.js';
import { CLOSED_MAINTENANCE_ITEMS } from '../helpers/maintenanceStatus.js';
import DisposalRequest from '../models/DisposalRequest.js';
import { authMiddleware } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import {
  bulkEquipmentSchema,
  createEquipmentSchema,
  updateEquipmentSchema,
} from '../helpers/schemas.js';
import { forbid, requireHcth } from '../helpers/accessControl.js';
import { equipmentReadScope, visibleEquipment } from '../helpers/equipmentReadScope.js';
import { getDepartmentPrefix } from '../helpers/constants.js';
import { generateSequentialCode } from '../helpers/codeGenerator.js';
import { findDuplicateEquipmentCodes, summarizeCodeConflicts } from '../helpers/equipmentImport.js';
import { equipmentReferenceFilter, unreservedEquipmentFilter } from '../helpers/equipmentWorkflowReservation.js';
import { withTransactionalAudit } from '../helpers/transactionalAudit.js';

const router = Router();

// GET /api/equipments
router.get('/', authMiddleware, async (req, res, next) => {
  try {
    const scope = await equipmentReadScope(req.user);
    const equipments = await Equipment.find({ ...scope, archivedAt: null }).sort({ createdAt: -1 });
    res.json(equipments.map(equipment => visibleEquipment(req.user, equipment)));
  } catch (error) {
    next(error);
  }
});

// GET /api/equipments/:code
router.get('/:code', authMiddleware, async (req, res, next) => {
  try {
    const filter = { code: req.params.code, archivedAt: null };
    const scope = await equipmentReadScope(req.user);
    const equipment = await Equipment.findOne({ ...filter, ...scope });
    if (!equipment) {
      if (await Equipment.exists(filter)) return forbid(res);
      return res.status(404).json({ message: 'Equipment not found' });
    }
    res.json(visibleEquipment(req.user, equipment));
  } catch (error) {
    next(error);
  }
});

// POST /api/equipments
router.post('/', authMiddleware, requireHcth, validateBody(createEquipmentSchema), async (req, res, next) => {
  try {
    const { typeCode = 'TB', ...payload } = req.body;
    const purchaseYear = payload.purchaseYear || new Date().getFullYear();
    const year = String(purchaseYear).slice(-2);
    const equipment = await withTransactionalAudit(async ({ session, audit }) => {
      const code = payload.code || await generateSequentialCode({
        key: 'equipment',
        prefix: `${getDepartmentPrefix(payload.department)}-${typeCode}.${year}`,
        model: Equipment,
        session,
      });
      const created = new Equipment({
        ...payload,
        code,
        purchaseYear,
        status: payload.status || 'Tốt',
        condition: payload.condition ?? 100,
      });
      await created.save({ session });
      await audit({
        action: 'TẠO MỚI',
        entity: 'Thiết bị',
        entityId: created.code,
        user: req.user.username,
        details: `Tạo tài sản: ${created.name}`,
      });
      return created;
    });
    res.status(201).json(equipment);
  } catch (error) {
    next(error);
  }
});

// POST /api/equipments/bulk
router.post('/bulk', authMiddleware, requireHcth, validateBody(bulkEquipmentSchema), async (req, res, next) => {
  try {
    const items = req.body;
    const duplicateGroups = findDuplicateEquipmentCodes(items);
    if (duplicateGroups.length > 0) {
      return res.status(409).json({
        message: `File nhập có mã tài sản trùng: ${summarizeCodeConflicts(duplicateGroups).join(', ')}. Chưa ghi dòng nào.`,
      });
    }
    const inserted = await withTransactionalAudit(async ({ session, audit }) => {
      const codes = items.map((item) => item.code);
      const existing = await Equipment.find({ code: { $in: codes } })
        .collation({ locale: 'vi', strength: 2 })
        .select('code')
        .session(session)
        .lean();
      if (existing.length > 0) {
        throw Object.assign(new Error(
          `Mã tài sản đã tồn tại: ${existing.slice(0, 10).map((item) => item.code).join(', ')}. Chưa ghi dòng nào.`,
        ), { statusCode: 409 });
      }
      const created = await Equipment.insertMany(items, { ordered: true, session });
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
    next(error);
  }
});

// DELETE /api/equipments/:code
router.delete('/:code', authMiddleware, requireHcth, async (req, res, next) => {
  try {
    const current = await Equipment.findOne({ code: req.params.code, archivedAt: null });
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
    const current = await Equipment.findOne({ code: req.params.code, archivedAt: null });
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
      const [activeRepair, activeMaintenance, activeDisposal] = await Promise.all([
        RepairRequest.exists({
          archivedAt: null,
          status: { $in: ['Chờ duyệt', 'Đã tiếp nhận', 'TGĐ phê duyệt', 'Đang sửa chữa'] },
          ...equipmentReferenceFilter(current),
        }),
        MaintenancePlan.exists({
          archivedAt: null,
          status: { $in: ['Đang lập', 'Chờ duyệt', 'TGĐ phê duyệt'] },
          items: {
            $elemMatch: {
              status: { $nin: CLOSED_MAINTENANCE_ITEMS },
              ...equipmentReferenceFilter(current),
            },
          },
        }),
        DisposalRequest.exists({
          status: { $in: ['Chờ duyệt', 'TGĐ phê duyệt'] },
          ...equipmentReferenceFilter(current, { idFields: ['equipmentId', 'activeEquipmentId'] }),
        }),
      ]);
      if (activeRepair || activeMaintenance || activeDisposal) {
        return res.status(409).json({
          message: 'Không được chuyển đơn vị khi tài sản còn hồ sơ sửa chữa, bảo dưỡng hoặc thanh lý chưa kết thúc.',
        });
      }
    }
    const requiresUnreserved = (req.body.department !== undefined && req.body.department !== current.department)
      || req.body.status !== undefined;
    const equipment = await withTransactionalAudit(async ({ session, audit }) => {
      const updated = await Equipment.findOneAndUpdate(
        {
          _id: current._id,
          archivedAt: null,
          status: current.status,
          ...(requiresUnreserved ? unreservedEquipmentFilter() : {}),
        },
        req.body,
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
