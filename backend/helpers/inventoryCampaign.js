import { normalizedInventoryPeriod } from './inventoryCreation.js';
import { inventoryProductGroups } from './inventoryProductGroups.js';
import { quantityLineViews } from './inventoryQuantities.js';

export function campaignExceptions(reports) {
  const issues = [];
  const identified = new Set();
  let duplicateCode;
  function remember(code) {
    if (!code) return;
    const key = normalizedInventoryPeriod(code);
    if (identified.has(key)) duplicateCode = code;
    identified.add(key);
  }
  for (const report of reports) {
    const add = (key, subject) => issues.push({ key: String(report._id) + '/' + key, reportId: report._id, department: report.department, subject });
    const lines = quantityLineViews(report);
    const linked = new Set(lines.flatMap(line => line.equipmentCodes));
    const countedByGroup = new Set((report.productCounts ?? []).flatMap(row => row.equipmentCodes));
    for (const item of report.items) {
      if (countedByGroup.has(item.equipmentCode)) continue;
      if (item.presence === 'found') remember(item.equipmentCode);
      if (item.presence === 'missing' && item.countPolicy === 'individual') {
        const searchedAt = item.observedLocation ? ' · đã tìm tại ' + item.observedLocation : '';
        add('missing/' + item.equipmentCode, 'Tìm thiết bị chưa thấy · ' + item.equipmentName + ' · ' + item.equipmentCode + searchedAt);
      }
    }
    for (const line of lines) {
      if (line.bookQuantity == null) add('ledger/' + line._id, line.reference + ' · ' + line.name + ' · chưa có số sổ');
      else if (line.surplus || line.shortage) add('ledger/' + line._id, line.reference + ' · ' + line.name + ' · ' + (line.surplus ? 'thừa ' + line.surplus : 'thiếu ' + line.shortage));
    }
    // The equipment register and the accounting ledger are different sources.
    for (const group of inventoryProductGroups(report)) {
      if (group.equipmentCodes.every(code => linked.has(code))) continue;
      const actual = group.count?.actualQuantity ?? group.individualFound;
      const delta = actual - group.equipmentCodes.length;
      add('group/' + group.key, group.name + ' · chưa có dòng sổ' + (delta ? ' · lệch danh mục ' + (delta > 0 ? '+' : '') + delta : ''));
    }
    const extraLocations = new Map((report.fieldObservations ?? []).filter(entry => entry.status === 'extra' && entry.extraId)
      .map(entry => [String(entry.extraId), entry.location]));
    for (const extra of report.extras ?? []) {
      remember(extra.equipmentCode);
      // A ledger link accounts for the quantity. The newly observed asset still needs a catalog identity.
      const identity = [extra.equipmentName, extra.equipmentCode, extraLocations.get(String(extra._id))].filter(Boolean).join(' · ');
      add('extra/' + extra._id, 'Xác minh thiết bị ngoài danh mục · ' + identity + ' · số lượng ' + (extra.actualQuantity ?? 1));
    }
  }
  return { issues, duplicateCode };
}
