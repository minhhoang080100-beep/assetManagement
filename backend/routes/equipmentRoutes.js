import { Router } from 'express';
import Equipment from '../models/Equipment.js';
import RepairRequest from '../models/RepairRequest.js';
import MaintenancePlan from '../models/MaintenancePlan.js';
import { authMiddleware } from '../middleware/auth.js';
import logAudit from '../helpers/logAudit.js';
import { validateBody } from '../middleware/validate.js';
import {
  bulkEquipmentSchema,
  createEquipmentSchema,
  equipmentMaintenanceSchema,
  updateEquipmentSchema,
} from '../helpers/schemas.js';
import { canAccessDepartment, departmentScopedQuery, forbid, requireHcth } from '../helpers/accessControl.js';
import { getDepartmentPrefix } from '../helpers/constants.js';
import { generateSequentialCode } from '../helpers/codeGenerator.js';

const router = Router();

// GET /api/equipments
router.get('/', authMiddleware, async (req, res, next) => {
  try {
    const equipments = await Equipment.find({ ...departmentScopedQuery(req.user), archivedAt: null }).sort({ createdAt: -1 });
    res.json(equipments);
  } catch (error) {
    next(error);
  }
});

// GET /api/equipments/:code
router.get('/:code', authMiddleware, async (req, res, next) => {
  try {
    const equipment = await Equipment.findOne({ code: req.params.code, archivedAt: null });
    if (!equipment) return res.status(404).json({ message: 'Equipment not found' });
    if (!canAccessDepartment(req.user, equipment.department)) return forbid(res);
    res.json(equipment);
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
    const code = payload.code || await generateSequentialCode({
      key: 'equipment',
      prefix: `${getDepartmentPrefix(payload.department)}-${typeCode}.${year}`,
      model: Equipment,
    });

    const equipment = new Equipment({
      ...payload,
      code,
      purchaseYear,
      status: payload.status || 'Tốt',
      condition: payload.condition ?? 100,
    });
    await equipment.save();
    await logAudit('TẠO MỚI', 'Thiết bị', equipment.code, req.user.username, `Tạo tài sản: ${equipment.name}`);
    res.status(201).json(equipment);
  } catch (error) {
    next(error);
  }
});

// POST /api/equipments/bulk
router.post('/bulk', authMiddleware, requireHcth, validateBody(bulkEquipmentSchema), async (req, res, next) => {
  try {
    const items = req.body;

    const inserted = await Equipment.insertMany(items, { ordered: false });
    await logAudit('NHẬP KHO', 'Thiết bị', 'N/A', req.user.username, `Nhập hàng loạt ${inserted.length} thiết bị từ Excel`);
    res.status(201).json({ message: `Đã nhập thành công ${inserted.length} thiết bị`, count: inserted.length });
  } catch (error) {
    // If ordered: false, it will insert what it can and throw error for duplicates
    if (error.code === 11000) {
       return res.status(201).json({ 
         message: `Đã nhập thành công một số thiết bị, bỏ qua các mã trùng lặp.`,
         details: error.writeErrors?.length || 'N/A'
       });
    }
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
    const result = await Equipment.findOneAndUpdate(
      { _id: current._id, status: 'Thanh lý', archivedAt: null },
      { archivedAt: new Date(), archivedBy: req.user.username, archiveReason: String(req.query.reason || 'Lưu trữ hồ sơ sau thanh lý') },
      { returnDocument: 'after' },
    );
    if (!result) return res.status(404).json({ message: 'Không tìm thấy thiết bị' });
    await logAudit('LƯU TRỮ', 'Thiết bị', req.params.code, req.user.username, `Lưu trữ hồ sơ tài sản sau thanh lý: ${result.name}`);
    res.json({ message: 'Đã chuyển hồ sơ tài sản vào kho lưu trữ' });
  } catch (error) {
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
      const [activeRepair, activeMaintenance] = await Promise.all([
        RepairRequest.exists({
          archivedAt: null,
          status: { $in: ['Chờ duyệt', 'Đã tiếp nhận', 'TGĐ phê duyệt', 'Đang sửa chữa'] },
          $or: [{ equipmentId: current._id }, { equipmentCode: current.code }],
        }),
        MaintenancePlan.exists({
          archivedAt: null,
          status: { $in: ['Đang lập', 'Chờ duyệt', 'TGĐ phê duyệt'] },
          items: {
            $elemMatch: {
              status: { $ne: 'Đã thực hiện' },
              $or: [{ equipmentId: current._id }, { equipmentCode: current.code }],
            },
          },
        }),
      ]);
      if (activeRepair || activeMaintenance) {
        return res.status(409).json({
          message: 'Không được chuyển đơn vị khi tài sản còn hồ sơ sửa chữa/bảo dưỡng chưa kết thúc.',
        });
      }
    }
    const equipment = await Equipment.findOneAndUpdate(
      { _id: current._id, archivedAt: null, status: current.status },
      req.body,
      { returnDocument: 'after', runValidators: true }
    );
    if (!equipment) return res.status(409).json({ message: 'Tài sản vừa thay đổi hoặc đã thanh lý; vui lòng tải lại.' });
    await logAudit('CẬP NHẬT', 'Thiết bị', req.params.code, req.user.username, `Cập nhật thông tin tài sản: ${equipment.name}`);
    res.json(equipment);
  } catch (error) {
    next(error);
  }
});

// POST /api/equipments/:code/maintenance — Ghi nhận bảo dưỡng (BM.05.06)
router.post('/:code/maintenance', authMiddleware, requireHcth, validateBody(equipmentMaintenanceSchema), async (req, res, next) => {
  try {
    const { type, description } = req.body;
    const equipment = await Equipment.findOneAndUpdate(
      { code: req.params.code, archivedAt: null, status: { $ne: 'Thanh lý' } },
      { $push: { history: { date: new Date(), type: type || 'Bảo dưỡng', description } } },
      { returnDocument: 'after' }
    );
    if (!equipment) return res.status(404).json({ message: 'Không tìm thấy thiết bị' });
    await logAudit('BẢO DƯỠNG', 'Thiết bị', req.params.code, req.user.username, `Ghi nhận bảo dưỡng: ${description}`);
    res.json(equipment);
  } catch (error) {
    next(error);
  }
});

export default router;
