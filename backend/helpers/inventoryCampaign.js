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
    const linkedExtras = new Set(lines.flatMap(line => line.extraIds.map(String)));
    const countedByGroup = new Set((report.productCounts ?? []).flatMap(row => row.equipmentCodes));
    for (const item of report.items) {
      if (item.presence !== 'found' || countedByGroup.has(item.equipmentCode)) continue;
      remember(item.equipmentCode);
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
    for (const extra of report.extras ?? []) {
      remember(extra.equipmentCode);
      if (!linkedExtras.has(String(extra._id))) add('extra/' + extra._id, extra.equipmentName + ' · ngoài sổ ' + (extra.actualQuantity ?? 1));
    }
  }
  return { issues, duplicateCode };
}
