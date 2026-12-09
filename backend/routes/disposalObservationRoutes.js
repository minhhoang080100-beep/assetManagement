import { Router } from 'express';
import { z } from 'zod';
import { authMiddleware, authorizeRoles } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { departmentScopedQuery, requireHcth } from '../helpers/accessControl.js';
import { withTransactionalAudit } from '../helpers/transactionalAudit.js';
import { isAccountingCustodian } from '../helpers/inventoryCustody.js';
import { lockBusinessActor as lockActor } from '../helpers/businessActor.js';
import { companyDay } from '../helpers/assetMovement.js';
import DisposalObservation from '../models/DisposalObservation.js';
import DisposalRequest from '../models/DisposalRequest.js';

const router = Router();
const text = z.string().trim().min(1).max(300);
const create = z.object({ equipmentName: text, location: text, reason: text.max(3000), quantity: z.number().int().min(1).max(10000) }).strict();
const inspect = z.object({
  review: text.max(3000), technicalOpinion: text.max(3000).optional(),
  outcome: z.enum(['Tiếp tục dùng', 'Đề nghị sửa chữa', 'Đề nghị điều chuyển', 'Trình thanh lý']),
}).strict();
const writeOff = z.object({ reference: text, effectiveOn: z.iso.date() }).strict();
router.use('/observations', authMiddleware);

router.get('/observations', async (req, res) => {
  const rows = await DisposalObservation.find(departmentScopedQuery(req.user, 'DISPOSAL')).sort({ createdAt: -1 })
    .populate('disposalIds', 'equipmentCode equipmentName status').lean();
  res.json(rows);
});
router.post('/observations', authorizeRoles('MANAGER', 'USER', 'HCTH'), validateBody(create), async (req, res) => {
  const row = await withTransactionalAudit(async ({ session, audit }) => {
    await lockActor(req.user, session);
    const result = new DisposalObservation({ ...req.body, reportedBy: req.user.username, department: req.user.department });
    await result.save({ session });
    await audit({ action: 'TẠO MỚI', entity: 'Đề nghị xử lý thiết bị', entityId: String(result._id), user: req.user.username, details: result.equipmentName + ' · ' + result.location });
    return result;
  });
  res.status(201).json(row);
});
router.post('/observations/:id/review', requireHcth, validateBody(inspect), async (req, res) => {
  const row = await withTransactionalAudit(async ({ session, audit }) => {
    await lockActor(req.user, session);
    const result = await DisposalObservation.findOneAndUpdate({ _id: req.params.id, reviewedAt: null },
      { $set: { ...req.body, reviewedBy: req.user.username, reviewedAt: new Date() } },
      { session, returnDocument: 'after', runValidators: true });
    if (!result) throw Object.assign(new Error('Đề nghị đã được kiểm tra hoặc không tồn tại.'), { statusCode: 409 });
    await audit({ action: 'CẬP NHẬT', entity: 'Đề nghị xử lý thiết bị', entityId: String(result._id), user: req.user.username, details: result.outcome + ' · ' + result.review });
    return result;
  });
  res.json(row);
});
router.post('/disposals/:id/inspection', authMiddleware, requireHcth, validateBody(z.object({ finding: text.max(3000) }).strict()), async (req, res) => {
  const row = await withTransactionalAudit(async ({ session, audit }) => {
    await lockActor(req.user, session);
    const result = await DisposalRequest.findOneAndUpdate({ _id: req.params.id, status: 'Chờ duyệt', 'inspection.finding': null },
      { $set: { inspection: { finding: req.body.finding, inspectedBy: req.user.username, inspectedAt: new Date() } } },
      { session, returnDocument: 'after', runValidators: true });
    if (!result) throw Object.assign(new Error('Hồ sơ đã được kiểm tra hoặc không còn chờ duyệt.'), { statusCode: 409 });
    await audit({ action: 'CẬP NHẬT', entity: 'Hồ sơ thanh lý', entityId: String(result._id), user: req.user.username, details: req.body.finding });
    return result.inspection;
  });
  res.json(row);
});
router.post('/disposals/:id/write-off', authMiddleware, validateBody(writeOff), async (req, res) => {
  if (!isAccountingCustodian(req.user)) return res.status(403).json({ message: 'Chỉ Kế toán nhận hồ sơ được xác nhận ghi giảm.' });
  if (req.body.effectiveOn > companyDay()) {
    return res.status(400).json({ message: 'Ngày đã ghi giảm không được nằm trong tương lai.' });
  }
  const row = await withTransactionalAudit(async ({ session, audit }) => {
    await lockActor(req.user, session);
    const result = await DisposalRequest.findOneAndUpdate({ _id: req.params.id, status: 'Đã thanh lý',
      'custody.accountingDepartment': req.user.department, 'custody.receivedAt': { $type: 'date' }, 'writeOff.recordedAt': null },
    { $set: { writeOff: { ...req.body, recordedBy: req.user.username, recordedAt: new Date() } } }, { session, returnDocument: 'after' });
    if (!result) throw Object.assign(new Error('Cần nhận hồ sơ đã thực hiện và chưa ghi giảm của đúng đơn vị Kế toán.'), { statusCode: 409 });
    await audit({ action: 'CẬP NHẬT', entity: 'Hồ sơ thanh lý', entityId: String(result._id), user: req.user.username, details: 'Đã ghi giảm theo ' + req.body.reference });
    return result.writeOff;
  });
  res.json(row);
});
export default router;
