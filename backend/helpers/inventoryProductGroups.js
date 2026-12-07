import { createHash } from 'node:crypto';
import { snapshotProducts } from './inventorySnapshotProducts.js';

export function inventoryProductGroups(report) {
  const receipts = new Map((report.productCounts || []).map(count => [count.key, count]));
  const products = [];
  for (const group of snapshotProducts(report)) {
    if (group.equipmentCodes.length === 1 && report.status !== 'Đang kiểm kê' && report.inventoryMode !== 'quantity') continue;
    const key = createHash('sha256').update(JSON.stringify([...group.equipmentCodes].sort())).digest('hex');
    const receipt = receipts.get(key);
    products.push({ ...group, key, ...(receipt && { count: receipt }) });
  }
  return products;
}

export function checkGroupedLedgerLinks(report) {
  if (!report.productCounts?.length) return;
  const keys = new Set(inventoryProductGroups(report).map(group => group.key));
  if (report.productCounts.some(receipt => !keys.has(receipt.key))) {
    throw Object.assign(new Error('Việc đổi liên kết sổ làm thay đổi thành phần nhóm đã đếm. Hãy bỏ kết quả nhóm đó trước khi tách hoặc gộp mã.'), { statusCode: 409 });
  }
}
