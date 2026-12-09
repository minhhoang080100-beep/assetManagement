import { Router } from 'express';
import { z } from 'zod';
import AssetLocation from '../models/AssetLocation.js';
import { newLocation, reviseLocation, locationAtDay, locationId } from '../helpers/assetLocation.js';
import { companyDay } from '../helpers/assetMovement.js';
import { lockBusinessActor } from '../helpers/businessActor.js';
import { requireHcth } from '../helpers/accessControl.js';
import { authMiddleware } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { withTransactionalAudit } from '../helpers/transactionalAudit.js';

const router = Router();
router.use(authMiddleware);
router.get('/', async (req, res, next) => {
  try {
    const on = req.query.on ?? companyDay();
    if (!z.iso.date().safeParse(on).success) return res.status(400).json({ message: 'Ngày tra cứu không hợp lệ.' });
    const docs = await AssetLocation.find({}).lean();
    const rows = docs.map(doc => locationAtDay(doc, on)).filter(row => row && (row.active || req.query.includeInactive === 'true'));
    return res.json(rows.sort((a, b) => a.label.localeCompare(b.label, 'vi') || a.id.localeCompare(b.id)));
  } catch (error) { return next(error); }
});
router.get('/:id/history', requireHcth, async (req, res, next) => {
  try {
    const id = locationId.safeParse(req.params.id);
    const row = id.success ? await AssetLocation.findById(id.data).lean() : null;
    if (!row) return res.status(404).json({ message: 'Không tìm thấy địa điểm.' });
    return res.json(row);
  } catch (error) { return next(error); }
});
async function saveLocation(req, res, next) {
  const { expectedRevision, id: newId, ...fields } = req.body;
  const id = locationId.safeParse(newId ?? req.params.id);
  if (!id.success) return res.status(400).json({ message: 'Mã địa điểm không hợp lệ.' });
  const version = { ...fields, recordedAt: new Date(), recordedBy: req.user.username };
  try {
    const stored = await withTransactionalAudit(async ({ session, audit }) => {
      await lockBusinessActor(req.user, session);
      let row;
      if (newId) {
        [row] = await AssetLocation.create([{ _id: id.data, revision: 1, versions: [version] }], { session });
      } else {
        row = await AssetLocation.findOneAndUpdate({ _id: id.data, revision: expectedRevision }, {
          $push: { versions: version }, $inc: { revision: 1 },
        }, { session, returnDocument: 'after', runValidators: true });
        if (!row) throw Object.assign(new Error('Địa điểm đã thay đổi. Vui lòng tải lại.'), { statusCode: 409 });
      }
      await audit({ action: newId ? 'TẠO MỚI' : 'CẬP NHẬT', entity: 'Địa điểm thiết bị', entityId: id.data,
        user: req.user.username, details: `Hiệu lực ${fields.effectiveOn} · ${fields.reference}` });
      return row;
    });
    return res.status(newId ? 201 : 200).json(locationAtDay(stored, fields.effectiveOn));
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ message: 'Mã địa điểm đã được sử dụng.' });
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
    return next(error);
  }
}
router.post('/', requireHcth, validateBody(newLocation), saveLocation);
router.put('/:id', requireHcth, validateBody(reviseLocation), saveLocation);
export default router;
