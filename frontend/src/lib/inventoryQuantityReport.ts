import type { InventoryAudit, InventoryProductGroup, InventoryQuantityLine } from './types';

export function productActualQuantity(group: InventoryProductGroup) {
  if (group.count) return group.count.actualQuantity;
  return group.individualFound + group.individualMissing === group.equipmentCodes.length ? group.individualFound : null;
}

// A fresh count can replace a conflicting legacy unit without discarding compatible historical units.
export function countUnitConflicts(unit: string | undefined, line?: InventoryQuantityLine) {
  if (!unit?.trim() || !line) return false;
  if (!line.unit?.trim()) return Boolean(line.unitConflict);
  const normalize = (value: string) => value.normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('vi');
  return normalize(unit) !== normalize(line.unit);
}

export function inventoryQuantityLinks(audit: InventoryAudit) {
  const items = new Map<string, string>();
  const extras = new Map<string, string>();
  for (const line of audit.quantityLines ?? []) {
    for (const code of line.equipmentCodes) items.set(code, line.reference);
    for (const id of line.extraIds) extras.set(id, line.reference);
  }
  return { items, extras };
}

export function inventoryQuantityCoverage(audit: InventoryAudit) {
  const links = inventoryQuantityLinks(audit);
  return {
    unlinkedItems: audit.items.filter(item => !links.items.has(item.equipmentCode)).length,
    unlinkedExtras: (audit.extras ?? []).filter(extra => !links.extras.has(extra._id)).length,
  };
}

export function quantityLineStatus(line: InventoryQuantityLine): string {
  if (line.unitConflict) return 'Cần đối chiếu đơn vị tính';
  if (!line.confirmed) {
    if (line.mode === 'coded' && !line.equipmentCodes.length && !line.extraIds.length) return 'Chờ gắn mã hoặc tài sản ngoài sổ';
    return line.actualQuantity == null ? 'Chưa kiểm' : 'Đang kiểm · chưa xác nhận';
  }
  return line.bookQuantity == null ? 'Đã kiểm · chưa có số sổ' : 'Đã đối chiếu';
}

interface UnitTotal {
  unit: string;
  lines: number;
  completed: number;
  book: number | null;
  actual: number | null;
  surplus: number | null;
  shortage: number | null;
}

// A partial or unknown row must not turn into a complete total. Surplus and
// shortage are summed independently from reconciled rows, never netted.
export function inventoryQuantityTotals(lines: InventoryQuantityLine[]): UnitTotal[] {
  const groups = new Map<string, UnitTotal>();
  for (const line of lines) {
    const unit = line.unit?.trim() ?? '';
    const key = unit.normalize('NFC').toLocaleLowerCase('vi');
    let total = groups.get(key);
    if (!total) {
      const start = unit ? 0 : null;
      total = { unit: unit || 'Chưa ghi ĐVT', lines: 0, completed: 0, book: start, actual: start, surplus: start, shortage: start };
      groups.set(key, total);
    }
    total.lines++;
    if (line.confirmed) total.completed++;
    total.book = addQuantity(total.book, line.bookQuantity);
    total.actual = addQuantity(total.actual, line.confirmed ? line.actualQuantity : null);
    total.surplus = addQuantity(total.surplus, line.confirmed ? line.surplus : null);
    total.shortage = addQuantity(total.shortage, line.confirmed ? line.shortage : null);
  }
  return [...groups.values()];
}

function addQuantity(total: number | null, value: number | null): number | null {
  if (total == null || value == null) return null;
  const sum = total + value;
  return Number.isSafeInteger(sum) ? sum : null;
}
