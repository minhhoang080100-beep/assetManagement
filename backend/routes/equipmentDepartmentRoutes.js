import { Router } from 'express';
import { z } from 'zod';
import Equipment from '../models/Equipment.js';
import { UNIT_CODE_MAP } from '../helpers/departments.js';
import { inventoryDepartments } from '../helpers/inventoryDepartments.js';
import { listDepartmentCodeOptions, registerDepartmentCode } from '../helpers/equipmentCodePrefix.js';
import { lockBusinessActor } from '../helpers/businessActor.js';
import { withTransactionalAudit } from '../helpers/transactionalAudit.js';
import { requireHcth } from '../helpers/accessControl.js';
import { authMiddleware } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';

const router = Router();
router.use(authMiddleware, requireHcth);

async function knownDepartments(session = null) {
  const fromAssets = await Equipment.distinct('department').session(session);
  return inventoryDepartments(fromAssets, session);
}

router.get('/', async (_req, res, next) => {
  try { res.json(await listDepartmentCodeOptions(await knownDepartments())); }
  catch (error) { next(error); }
});

const registration = z.object({
  department: z.string().trim().min(1).max(300),
  unit: z.enum(Object.keys(UNIT_CODE_MAP)),
  abbreviation: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,12}$/, 'Mã viết tắt gồm 1 đến 12 chữ cái A–Z hoặc chữ số.'),
}).strict();

router.post('/', validateBody(registration), async (req, res, next) => {
  try {
    const row = await withTransactionalAudit(async ({ session, audit }) => {
      await lockBusinessActor(req.user, session);
      const { department, unit, abbreviation } = req.body;
      if (!(await knownDepartments(session)).has(department)) {
        throw Object.assign(new Error('Phòng ban chưa có trong danh mục thiết bị hoặc tài khoản hoạt động.'), { statusCode: 400 });
      }
      const mapping = await registerDepartmentCode(department, unit, abbreviation, session);
      await audit({ action: 'TẠO MỚI', entity: 'Mã phòng ban', entityId: mapping.prefix, user: req.user.username, details: department });
      return mapping;
    });
    res.status(201).json(row);
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ message: 'Phòng ban hoặc mã viết tắt này đã được đăng ký.' });
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
    return next(error);
  }
});

export default router;
