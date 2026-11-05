import { Router } from 'express';
import RepairRequest from '../models/RepairRequest.js';
import Equipment from '../models/Equipment.js';
import { authMiddleware } from '../middleware/auth.js';
import logAudit from '../helpers/logAudit.js';
import { validateBody } from '../middleware/validate.js';
import { createRepairSchema, updateRepairSchema } from '../helpers/schemas.js';
import { canAccessDepartment, departmentScopedQuery, forbid, isHcth, requireHcth } from '../helpers/accessControl.js';
import { canApproveWorkflow } from '../helpers/workflowApproval.js';
import { generateSequentialCode } from '../helpers/codeGenerator.js';
import { withBestEffortTransaction } from '../helpers/transaction.js';
import { parseNonFutureWorkflowDate } from '../helpers/workflowDates.js';

const router = Router();

const REPAIR_TRANSITIONS = {
  HCTH: {
    'Chờ duyệt': ['Đã tiếp nhận'],
    'TGĐ phê duyệt': ['Đang sửa chữa'],
    'Đang sửa chữa': ['Đã hoàn thành'],
  },
  DIRECTOR: {
    'Đã tiếp nhận': ['TGĐ phê duyệt', 'Từ chối'],
  },
  DEPUTY_DIRECTOR: {
    'Đã tiếp nhận': ['TGĐ phê duyệt', 'Từ chối'],
  },
};

function roleForWorkflow(user) {
  return isHcth(user) ? 'HCTH' : user?.role;
}

function canTransition(user, from, to) {
  return REPAIR_TRANSITIONS[roleForWorkflow(user)]?.[from]?.includes(to) || false;
}

function addYears(dateValue, years) {
  const date = new Date(dateValue);
  date.setFullYear(date.getFullYear() + years);
  return date;
}

router.get('/', authMiddleware, async (req, res, next) => {
  try {
    const repairs = await RepairRequest.find({ ...departmentScopedQuery(req.user), archivedAt: null }).sort({ createdAt: -1 });
    res.json(repairs);
  } catch (error) {
    next(error);
  }
});

router.post('/', authMiddleware, validateBody(createRepairSchema), async (req, res, next) => {
  try {
    const equipment = await Equipment.findOne({ _id: req.body.equipmentId, archivedAt: null });
    if (!equipment) return res.status(404).json({ message: 'Không tìm thấy thiết bị trong danh mục tài sản.' });
    if (!canAccessDepartment(req.user, equipment.department)) return forbid(res, 'Không được báo sửa thiết bị của đơn vị khác.');
    if (equipment.status === 'Thanh lý') {
      return res.status(400).json({ message: 'Thiết bị đã thanh lý, không thể lập phiếu sửa chữa.' });
    }

    const year = String(new Date().getFullYear()).slice(-2);
    const reqCode = await generateSequentialCode({ key: 'repair', prefix: `SC-${year}`, model: RepairRequest, field: 'reqCode' });
    const requestedDate = new Date();
    const repair = new RepairRequest({
      equipmentId: equipment._id,
      equipmentCode: equipment.code,
      equipmentName: equipment.name,
      department: equipment.department,
      issue: req.body.issue,
      requestType: req.body.requestType,
      requesterName: req.body.requesterName,
      attachment: req.body.attachment,
      reqCode,
      requestedDate,
      requestedBy: req.user.username,
      retentionUntil: addYears(requestedDate, 2),
      status: 'Chờ duyệt',
    });
    await repair.save();
    await logAudit('TẠO MỚI', 'Phiếu sửa chữa', repair.reqCode, req.user.username, `Tạo BM.HCTH.05.04 cho thiết bị: ${repair.equipmentCode}`);
    res.status(201).json(repair);
  } catch (error) {
    next(error);
  }
});

router.put('/:id', authMiddleware, validateBody(updateRepairSchema), async (req, res, next) => {
  try {
    let result;
    await withBestEffortTransaction(async (session) => {
      const repair = await RepairRequest.findOne({ _id: req.params.id, archivedAt: null }).session(session);
      if (!repair) throw Object.assign(new Error('Không tìm thấy phiếu'), { statusCode: 404 });
      if (!canAccessDepartment(req.user, repair.department)) {
        throw Object.assign(new Error('Bạn không có quyền thực hiện thao tác này.'), { statusCode: 403 });
      }
      if (!canTransition(req.user, repair.status, req.body.status)) {
        throw Object.assign(new Error(`Không được chuyển trạng thái từ "${repair.status}" sang "${req.body.status}".`), { statusCode: 403 });
      }

      let equipment;
      if (repair.equipmentId) {
        equipment = await Equipment.findOne({
          _id: repair.equipmentId,
          code: repair.equipmentCode,
          archivedAt: null,
          status: { $ne: 'Thanh lý' },
        }).session(session);
      } else {
        // Safe legacy backfill: equipment.code is globally unique and the
        // department must still match the original repair request.
        equipment = await Equipment.findOne({
          code: repair.equipmentCode,
          department: repair.department,
          archivedAt: null,
          status: { $ne: 'Thanh lý' },
        }).session(session);
        if (equipment) repair.equipmentId = equipment._id;
      }
      if (!equipment || equipment.department !== repair.department) {
        throw Object.assign(new Error('Thiết bị liên kết không còn hợp lệ hoặc đã đổi đơn vị.'), { statusCode: 409 });
      }

      if (isHcth(req.user) && req.body.status === 'Đã tiếp nhận') {
        if (!req.body.hcthAssessment || !String(req.body.hcthProposal || '').trim()) {
          throw Object.assign(new Error('HCTH phải ghi kết quả kiểm tra và đề xuất xử lý.'), { statusCode: 400 });
        }
        repair.hcthAssessment = req.body.hcthAssessment;
        repair.hcthAssessmentNote = req.body.hcthAssessmentNote;
        repair.hcthProposal = req.body.hcthProposal;
        repair.assessedBy = req.user.username;
        repair.assessedDate = new Date();
        repair.receivedDate = new Date();
        repair.receiptSlaDeadline = new Date(repair.requestedDate.getTime() + 24 * 60 * 60 * 1000);
        repair.dueDate = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
      }

      if (['DIRECTOR', 'DEPUTY_DIRECTOR'].includes(req.user.role)) {
        if (!(await canApproveWorkflow(req.user, 'REPAIR'))) {
          throw Object.assign(new Error('Phó Tổng giám đốc chưa có ủy quyền sửa chữa còn hiệu lực.'), { statusCode: 403 });
        }
      }

      if (req.body.status === 'Đang sửa chữa') {
        equipment.status = 'Đang sửa chữa';
        await equipment.save({ session });
      }

      if (req.body.status === 'Đã hoàn thành') {
        if (!String(req.body.solution || '').trim() || !String(req.body.performedBy || '').trim() || !req.body.acceptance) {
          throw Object.assign(new Error('Cần giải pháp, người thực hiện và biên bản nghiệm thu BM.HCTH.05.03.'), { statusCode: 400 });
        }
        if (req.body.acceptance.testResult !== 'Đạt') {
          throw Object.assign(new Error('Chỉ được hoàn thành khi kiểm tra vận hành đạt yêu cầu.'), { statusCode: 400 });
        }

        const completedAt = parseNonFutureWorkflowDate(
          req.body.completedDate || new Date(),
          'Ngày hoàn tất sửa chữa',
        );
        const acceptanceAt = parseNonFutureWorkflowDate(
          req.body.acceptance.acceptanceDate,
          'Ngày nghiệm thu sửa chữa',
        );

        repair.solution = req.body.solution;
        repair.cost = req.body.cost ?? repair.cost;
        repair.performedBy = req.body.performedBy;
        repair.completedDate = completedAt;
        repair.acceptance = {
          ...req.body.acceptance,
          acceptanceDate: acceptanceAt,
        };
        equipment.status = 'Tốt';
        const costText = repair.cost ? ` Chi phí: ${repair.cost.toLocaleString('vi-VN')} VNĐ.` : '';
        equipment.history.push({
          date: repair.completedDate,
          type: repair.requestType,
          description: `Khắc phục: ${repair.issue}. Giải pháp: ${repair.solution}.${costText} Nghiệm thu: ${repair.acceptance.acceptanceNote}. Mã phiếu: ${repair.reqCode}`,
        });
        await equipment.save({ session });
      }

      repair.status = req.body.status;
      await repair.save({ session });
      result = repair;
    });

    await logAudit('CẬP NHẬT', 'Phiếu sửa chữa', result.reqCode, req.user.username, `Cập nhật trạng thái phiếu sửa chữa: ${result.status}`);
    res.json(result);
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
    next(error);
  }
});

router.delete('/:id', authMiddleware, requireHcth, async (req, res, next) => {
  try {
    const current = await RepairRequest.findOne({ _id: req.params.id, archivedAt: null });
    if (!current) return res.status(404).json({ message: 'Không tìm thấy phiếu sửa chữa' });
    if (!['Chờ duyệt', 'Từ chối', 'Đã hoàn thành'].includes(current.status)) {
      return res.status(400).json({ message: 'Không được lưu trữ phiếu khi thiết bị đang trong quy trình sửa chữa.' });
    }
    const result = await RepairRequest.findOneAndUpdate(
      { _id: current._id, status: current.status, archivedAt: null },
      { archivedAt: new Date(), archivedBy: req.user.username, archiveReason: String(req.query.reason || 'Lưu trữ hồ sơ') },
      { returnDocument: 'after' },
    );
    if (!result) return res.status(409).json({ message: 'Phiếu vừa thay đổi; vui lòng tải lại.' });
    await logAudit('LƯU TRỮ', 'Phiếu sửa chữa', result.reqCode, req.user.username, `Lưu trữ phiếu sửa chữa: ${result.equipmentCode}`);
    res.json({ message: 'Đã chuyển phiếu sửa chữa vào kho lưu trữ' });
  } catch (error) {
    next(error);
  }
});

export default router;
