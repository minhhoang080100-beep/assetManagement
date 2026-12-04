import { z } from 'zod';
import User from '../models/User.js';
import { authMiddleware, authorizeRoles } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { withTransactionalAudit } from '../helpers/transactionalAudit.js';
import { passwordVersionFilter } from '../helpers/passwordVersion.js';

const confirmation = z.object({
  comment: z.string().trim().min(1).max(1000),
  expectedRevision: z.number().int().nonnegative(),
}).strict();
const error = (statusCode, message) => Object.assign(new Error(message), { statusCode, expose: true });

export function registerDepartmentConfirmation(router, Model, entity) {
  router.post('/:id/department-confirmation', authMiddleware, authorizeRoles('MANAGER'), validateBody(confirmation),
    async (req, res, next) => {
      try {
        const result = await withTransactionalAudit(async ({ session, audit }) => {
          // A concurrent account reassignment/revocation must conflict with the sign-off.
          const actor = await User.findOneAndUpdate({
            _id: req.user.id, role: 'MANAGER', department: req.user.department, fullName: req.user.fullName,
            isActive: { $ne: false }, mustChangePassword: false, isNamedAccount: true,
            ...passwordVersionFilter(req.user.passwordVersion),
          }, { $inc: { approvalAuthorityRevision: 1 } }, { session, returnDocument: 'after', timestamps: false })
            .select('username fullName department').lean();
          if (!actor?.fullName?.trim() || !actor.department?.trim()) {
            throw error(403, 'Chỉ tài khoản định danh của trưởng đơn vị mới được xác nhận phiếu.');
          }
          const doc = await Model.findOne({ _id: req.params.id, department: actor.department, archivedAt: null }).session(session);
          if (!doc) throw error(404, 'Không tìm thấy phiếu thuộc đơn vị của bạn.');
          if (!doc.requestedBy || [doc.requestedBy, doc.lastResubmittedBy].includes(actor.username)) {
            throw error(403, 'Phiếu cần xác định người lập và người xác nhận độc lập của đơn vị.');
          }
          const revision = doc.revisionCount ?? 0;
          if (doc.status !== 'Chờ duyệt' || req.body.expectedRevision !== revision || doc.departmentConfirmation) {
            throw error(409, 'Phiếu đã thay đổi hoặc đã được xác nhận. Hãy tải lại phiếu.');
          }
          doc.departmentConfirmation = {
            userId: actor._id, username: actor.username, fullName: actor.fullName, department: actor.department,
            confirmedAt: new Date(), comment: req.body.comment, revision,
          };
          await doc.save({ session, validateModifiedOnly: true });
          await audit({
            action: 'XÁC NHẬN ĐƠN VỊ', entity, entityId: doc.reqCode || String(doc._id), user: actor.username,
            details: `Xác nhận của ${actor.department} cho phiên bản ${revision + 1}: ${req.body.comment}`,
          });
          return doc;
        });
        return res.json(result);
      } catch (err) {
        return next(err);
      }
    });
}
