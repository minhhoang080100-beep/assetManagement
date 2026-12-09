import InventoryAudit from '../models/InventoryAudit.js';
import { isHcth } from '../helpers/accessControl.js';
import { inventoryAttribution, inventoryCounterWriteScope, inventoryReportResponse, lockInventoryActor } from '../helpers/inventoryAccess.js';
import { inventoryProductGroups } from '../helpers/inventoryProductGroups.js';
import { quantityCountReceipt, quantityError, reopenLinkedQuantity } from '../helpers/inventoryQuantities.js';
import { inventoryRevisionFilter } from '../helpers/inventoryResults.js';
import { roomCountRevisionSchema, productCountSchema } from '../helpers/inventorySchemas.js';
import { withTransactionalAudit } from '../helpers/transactionalAudit.js';
import { authMiddleware } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';

function describeCount(count) {
  return count ? [count.actualQuantity, count.unit].filter(value => value !== undefined && value !== '').join(' ')
    + ' (' + quantityCountReceipt({ ...count, confirmed: true }) + ')' : 'chưa đếm theo nhóm';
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
        if (!remove && group.countPolicy === 'individual') throw quantityError(409, 'Máy tính cần được xác nhận từng chiếc bằng tem hoặc căn cứ nhận diện.');
        const multiRoom = report.fieldLocations?.length > 1;
        const location = req.body.location;
        if (multiRoom ? !report.fieldLocations.includes(location) : location !== undefined) {
          throw quantityError(400, 'Chọn một phòng nằm trong phạm vi biên bản.');
        }
        const previous = multiRoom ? group.locationCounts?.find(row => row.location === location) : group.count;
        if (remove && !previous) throw quantityError(409, 'Chưa có số thực kiểm tại vị trí đã chọn để bỏ.');
        const attribution = inventoryAttribution(req.user, req.body.inspectorName, { requireInspector: false });
        let receipt, roomCounts;
        if (multiRoom) {
          roomCounts = (report.roomProductCounts || []).filter(row => row.key !== group.key || row.location !== location);
          if (!remove) roomCounts.push({ key: group.key, location, actualQuantity: req.body.actualQuantity, note: req.body.note || '', ...attribution });
          const readings = roomCounts.filter(row => row.key === group.key);
          if (report.fieldLocations.every(room => readings.some(row => row.location === room))) {
            const total = readings.reduce((n, row) => n + row.actualQuantity, 0);
            if (!Number.isSafeInteger(total)) throw quantityError(400, 'Tổng số lượng vượt giới hạn.');
            receipt = { key: group.key, equipmentCodes: group.equipmentCodes, actualQuantity: total, ...attribution };
          }
        } else if (!remove) {
          // This is a fresh count of the entire product, including any units counted previously.
          receipt = { key: group.key, equipmentCodes: group.equipmentCodes, actualQuantity: req.body.actualQuantity,
            unit: req.body.unit ?? group.count?.unit, ...attribution, note: req.body.note ?? '' };
        }
        const counts = (report.productCounts || []).filter(count => count.key !== group.key);
        if (receipt) counts.push(receipt);
        const update = { $set: { productCounts: counts, ...(multiRoom && { roomProductCounts: roomCounts }) }, $inc: { revision: 1 } };
        // All members of this group belong to the same ledger line (or none).
        const reopened = reopenLinkedQuantity(update, report.quantityLines, 'equipmentCodes', group.equipmentCodes[0]);
        const saved = await InventoryAudit.findOneAndUpdate({
          _id: report._id, ...writer, status: 'Đang kiểm kê', completionToken: { $exists: false },
          ...inventoryRevisionFilter(req.body.expectedRevision),
        }, update, { session, runValidators: true, returnDocument: 'after' }).lean();
        if (!saved) throw quantityError(409, 'Biên bản vừa thay đổi. Vui lòng tải lại.');
        await audit({ action: 'CẬP NHẬT', entity: 'Biên bản kiểm kê', entityId: String(saved._id), user: req.user.username,
          details: `${remove ? 'Bỏ' : 'Ghi'} số lượng nhóm ${group.name} (${location || group.department}; mã: ${group.equipmentCodes.join(', ')}). Trước: ${describeCount(previous)}. Sau: ${describeCount(multiRoom ? roomCounts.find(row => row.key === group.key && row.location === location) : receipt)}.${reopened}` });
        return saved;
      });
      res.json(await inventoryReportResponse(saved, req.user));
    } catch (error) { next(error); }
  };
}

export function registerInventoryProductRoutes(router) {
  const base = '/audits/:id/product-groups/:key';
  router.put(base + '/count', authMiddleware, validateBody(productCountSchema), recordProduct(false));
  router.post(base + '/remove', authMiddleware, validateBody(roomCountRevisionSchema), recordProduct(true));
}
