import type { InventoryExtra, InventoryItem } from './types';

function namesById<T extends { equipmentName: string }>(rows: T[], id: (row: T) => string) {
  const totals = new Map<string, number>();
  const entries = rows.map(row => {
    const name = row.equipmentName?.trim() || 'Thiết bị chưa ghi tên';
    const normalized = name.normalize('NFC').replace(/\s+/gu, ' ').toLocaleLowerCase('vi');
    const index = (totals.get(normalized) ?? 0) + 1;
    totals.set(normalized, index);
    return { id: id(row), name, normalized, index };
  });
  return new Map(entries.map(entry => [
    entry.id,
    totals.get(entry.normalized) === 1 ? entry.name : `${entry.name} (dòng ${entry.index})`,
  ]));
}

export const inventoryDeviceNames = (items: InventoryItem[]) => namesById(items, item => item.equipmentCode);
export const inventoryExtraNames = (extras: InventoryExtra[]) => namesById(extras, extra => extra._id);

export function exactInventoryCodes(codes: string[], search: string): Set<string> {
  const tag = search.trim();
  if (!tag) return new Set();
  if (codes.includes(tag)) return new Set([tag]);
  const normalized = tag.normalize('NFC').toLocaleLowerCase('vi');
  return new Set(codes.filter(code => code.trim().normalize('NFC').toLocaleLowerCase('vi') === normalized));
}
