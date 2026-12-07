import { createHash } from 'node:crypto';
import { hasVerifiedObservation } from './inventoryResults.js';

const normalized = value => String(value ?? '').normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('vi');

// Preview and counting use the same product boundaries and order of first appearance.
function snapshotProducts(report) {
  const ledgers = new Map();
  for (const line of report.quantityLines || []) {
    for (const code of line.equipmentCodes) ledgers.set(code, line);
  }
  const grouped = new Map();
  for (const item of report.items || []) {
    const name = normalized(item.equipmentName);
    const department = normalized(item.department);
    const ledger = ledgers.get(item.equipmentCode);
    const identity = name && department && item.equipmentCode
      ? JSON.stringify([department, name, normalized(item.specs), String(ledger?._id ?? '')])
      : Symbol(); // Retain an incomplete legacy entry as a separate row.
    let group = grouped.get(identity);
    if (!group) {
      group = { name: item.equipmentName, department: item.department, ...(item.specs && { specs: item.specs }),
        ...(ledger && { ledgerReference: ledger.reference }), equipmentCodes: [], individualFound: 0, individualMissing: 0 };
      grouped.set(identity, group);
    }
    group.equipmentCodes.push(item.equipmentCode);
    if (hasVerifiedObservation(item)) {
      if (item.presence === 'found') group.individualFound++;
      else group.individualMissing++;
    }
  }
  return grouped.values();
}

export function inventoryProductPreview(items) {
  return Array.from(snapshotProducts({ items }), group => ({
    name: group.name, ...(group.specs && { specs: group.specs }), quantity: group.equipmentCodes.length,
  }));
}

export function inventoryProductGroups(report) {
  const receipts = new Map((report.productCounts || []).map(count => [count.key, count]));
  const products = [];
  for (const group of snapshotProducts(report)) {
    if (group.equipmentCodes.length < 2) continue;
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
