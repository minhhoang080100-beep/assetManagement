import { authorizeRoles, authMiddleware } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { accountingDestinations, handoffSchema, isAccountingCustodian, receiptSchema } from '../helpers/inventoryCustody.js';
import { addRetentionYears } from '../helpers/procurementNotice.js';
import { withTransactionalAudit } from '../helpers/transactionalAudit.js';
import User from '../models/User.js';

function fail(statusCode, message) { return Object.assign(new Error(message), { statusCode }); }

// Abort a read-only transaction on an exact replay, without a second audit event.
class RecordedCustody extends Error {
  constructor(custody) { super(); this.custody = custody; }
}

export function registerCustodyRoutes(router, path, Model, closedStatus, years, entity) {
  async function record(req, res, next, receiving) {
    try {
      if (!/^[a-f\d]{24}$/i.test(req.params.id)) throw fail(400, 'Mã hồ sơ không hợp lệ.');
      if (receiving && !isAccountingCustodian(req.user)) throw fail(403, 'Chỉ đơn vị Kế toán nhận bàn giao được xác nhận.');
      const { id, username, department } = req.user;
      const filter = { _id: req.params.id };
      if (receiving) Object.assign(filter, { status: closedStatus, 'custody.accountingDepartment': department, 'custody.sentAt': { $type: 'date' } });
      const saved = await withTransactionalAudit(async ({ session, audit }) => {
        // Serialize the signature with concurrent changes to the account's role or department.
        const actor = await User.updateOne(
          { _id: id, username, department, role: req.user.role, isActive: { $ne: false } },
          { $inc: { approvalAuthorityRevision: 1 } }, { session, timestamps: false },
        );
        if (!actor.matchedCount) throw fail(403, 'Quyền giao nhận hồ sơ của tài khoản đã thay đổi.');
        const file = await Model.findOne(filter).select('department items.department status completedDate retentionUntil custody').session(session).lean();
        if (!file) throw fail(404, 'Không tìm thấy hồ sơ bàn giao.');
        if (file.status !== closedStatus) throw fail(409, 'Cần hoàn tất hồ sơ trước khi bàn giao.');
        const { signedReference, hcthLocation, accountingDepartment, accountingLocation } = req.body;
        const previous = file.custody;
        const now = new Date();
        let fields, details, condition;
        if (receiving) {
          if (String(previous.senderId) === id) throw fail(403, 'Người giao và người xác nhận nhận phải là hai tài khoản riêng.');
          if (previous.receivedAt) {
            if (String(previous.receiverId) === id && previous.accountingLocation === accountingLocation) throw new RecordedCustody(previous);
            throw fail(409, 'Đơn vị Kế toán đã xác nhận nhận hồ sơ.');
          }
          condition = { 'custody.receivedAt': null };
          fields = { 'custody.receivedBy': username, 'custody.receiverId': id, 'custody.receivedAt': now, 'custody.accountingLocation': accountingLocation };
          details = `${department} xác nhận đã nhận bản giấy có ký ${previous.signedReference}. Vị trí lưu: ${accountingLocation}`;
        } else {
          if (previous) {
            if (String(previous.senderId) === id && previous.accountingDepartment === accountingDepartment && previous.signedReference === signedReference && previous.hcthLocation === hcthLocation) throw new RecordedCustody(previous);
            throw fail(409, 'HCTH đã ghi bàn giao hồ sơ này.');
          }
          if (!accountingDestinations(file).includes(accountingDepartment)) throw fail(400, 'Đơn vị Kế toán nhận không phù hợp phạm vi hồ sơ.');
          condition = { custody: null };
          fields = { custody: { signedReference, hcthLocation, accountingDepartment, sentBy: username, senderId: id, sentAt: now },
            retentionUntil: file.retentionUntil ?? addRetentionYears(file.completedDate || now, years) };
          details = `HCTH bàn giao bản giấy có ký ${signedReference} cho ${accountingDepartment}. Bản HCTH lưu tại: ${hcthLocation}`;
        }
        const saved = await Model.findOneAndUpdate({ ...filter, status: closedStatus, ...condition }, { $set: fields },
          { session, returnDocument: 'after', runValidators: true }).select('custody').lean();
        if (!saved) throw fail(409, 'Hồ sơ bàn giao vừa thay đổi. Vui lòng tải lại.');
        await audit({ action: 'CẬP NHẬT', entity, entityId: req.params.id, user: username, details });
        return saved.custody;
      });
      return res.json(saved);
    } catch (error) {
      if (error instanceof RecordedCustody) return res.json(error.custody);
      if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
      return next(error);
    }
  }
  router.post(`${path}/:id/handoff`, authMiddleware, authorizeRoles('HCTH'), validateBody(handoffSchema), (req, res, next) => record(req, res, next, false));
  router.post(`${path}/:id/receipt`, authMiddleware, authorizeRoles('USER', 'MANAGER'), validateBody(receiptSchema), (req, res, next) => record(req, res, next, true));
}
