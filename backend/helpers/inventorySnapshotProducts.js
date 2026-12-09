import { hasVerifiedObservation } from './inventoryResults.js';

const normalized = value => String(value ?? '').normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('vi');

// Preview and counting use the same product boundaries and order of first appearance.
export function snapshotProducts(report) {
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
      ? JSON.stringify([department, name, normalized(item.specs), String(ledger?._id ?? ''), item.countPolicy ?? 'group'])
      : Symbol(); // Retain an incomplete legacy entry as a separate row.
    let group = grouped.get(identity);
    if (!group) {
      group = { name: item.equipmentName, department: item.department, ...(item.specs && { specs: item.specs }),
        ...(item.countPolicy && { countPolicy: item.countPolicy }),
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
  // The catalog is loaded by date. A newly created inventory lists its snapshot by code.
  const ordered = [...items].sort((a, b) => a.equipmentCode < b.equipmentCode ? -1 : a.equipmentCode > b.equipmentCode ? 1 : 0);
  return Array.from(snapshotProducts({ items: ordered }), group => ({
    name: group.name, ...(group.specs && { specs: group.specs }), quantity: group.equipmentCodes.length,
  }));
}
