import InventoryAudit from '../models/InventoryAudit.js';
import { isHcth } from '../helpers/accessControl.js';
import { inventoryAttribution, inventoryCounterWriteScope, inventoryReportView, lockInventoryActor } from '../helpers/inventoryAccess.js';
import { inventoryProductGroups } from '../helpers/inventoryProductGroups.js';
import { quantityCountReceipt, quantityError, reopenLinkedQuantity } from '../helpers/inventoryQuantities.js';
import { inventoryRevisionFilter } from '../helpers/inventoryResults.js';
import { inventoryRevisionSchema, productCountSchema } from '../helpers/inventorySchemas.js';
import { withTransactionalAudit } from '../helpers/transactionalAudit.js';
import { authMiddleware } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';

function describeCount(count) {
  return count ? count.actualQuantity + ' (' + quantityCountReceipt({ ...count, confirmed: true }) + ')' : 'chưa đếm theo nhóm';
}

function recordProduct(remove) {
  return async (req, res, next) => {
    try {
      const writer = inventoryCounterWriteScope(req.user);
      const saved = await withTransactionalAudit(async ({ session, audit }) => {
        await lockInventoryActor(req.user, session);
        const report = await InventoryAudit.findOne({ _id: req.params.id, ...writer }).select('+completionToken').session(session).lean();
        if (!report) throw quantityError(isHcth(req.user) ? 404 : 403, 'Không thể ghi kết quả kiểm kê trên biên bản này.');
        if (report.status !== 'Đang kiểm kê' || report.completionToken || (report.revision ?? 0) !== req.body.expectedRevision) {
          throw quantityError(409, 'Biên bản đã chốt hoặc vừa thay đổi. Vui lòng tải lại trước khi ghi số lượng.');
        }
        const group = inventoryProductGroups(report).find(g => g.key === req.params.key);
        if (!group) throw quantityError(404, 'Nhóm sản phẩm không có trong phiên bản biên bản này.');
        if (remove && !group.count) throw quantityError(409, 'Nhóm chưa có số lượng thực kiểm để bỏ.');
        let receipt;
        if (!remove) {
          if (group.individualFound + group.individualMissing === group.equipmentCodes.length) {
            throw quantityError(409, 'Tất cả mã của nhóm đã có kết quả riêng. Hãy sửa mã cần điều chỉnh.');
          }
          if (req.body.actualQuantity < group.individualFound) {
            throw quantityError(400, 'Tổng số lượng thực kiểm không được nhỏ hơn số tài sản đã xác nhận tìm thấy theo mã.');
          }
          const attribution = inventoryAttribution(req.user, req.body.inspectorName);
          if (!attribution.inspectorName) throw quantityError(400, 'Cần nhập họ tên người trực tiếp kiểm kê.');
          receipt = { key: group.key, equipmentCodes: group.equipmentCodes, actualQuantity: req.body.actualQuantity,
            ...attribution, note: req.body.note ?? '' };
        }
        const counts = (report.productCounts || []).filter(count => count.key !== group.key);
        if (receipt) counts.push(receipt);
        const update = { $set: { productCounts: counts }, $inc: { revision: 1 } };
        // All members of this group belong to the same ledger line (or none).
        const reopened = reopenLinkedQuantity(update, report.quantityLines, 'equipmentCodes', group.equipmentCodes[0]);
        const saved = await InventoryAudit.findOneAndUpdate({
          _id: report._id, ...writer, status: 'Đang kiểm kê', completionToken: { $exists: false },
          ...inventoryRevisionFilter(req.body.expectedRevision),
        }, update, { session, runValidators: true, returnDocument: 'after' }).lean();
        if (!saved) throw quantityError(409, 'Biên bản vừa thay đổi. Vui lòng tải lại.');
        await audit({ action: 'CẬP NHẬT', entity: 'Biên bản kiểm kê', entityId: String(saved._id), user: req.user.username,
          details: `${remove ? 'Bỏ' : 'Ghi'} số lượng nhóm ${group.name} (${group.department}; mã: ${group.equipmentCodes.join(', ')}). Trước: ${describeCount(group.count)}. Sau: ${describeCount(receipt)}.${reopened}` });
        return saved;
      });
      res.json(inventoryReportView(saved, req.user));
    } catch (error) { next(error); }
  };
}

export function registerInventoryProductRoutes(router) {
  const base = '/audits/:id/product-groups/:key';
  router.put(base + '/count', authMiddleware, validateBody(productCountSchema), recordProduct(false));
  router.post(base + '/remove', authMiddleware, validateBody(inventoryRevisionSchema), recordProduct(true));
}
