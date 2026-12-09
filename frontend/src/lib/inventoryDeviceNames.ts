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

export function inventoryTagCode(value: string): string {
  const raw = value.trim();
  if (!/^https?:\/\//i.test(raw)) return raw;
  try {
    const path = new URL(raw).pathname.match(/^\/equipment\/([^/]+)\/?$/u);
    return path ? decodeURIComponent(path[1]) : '';
  } catch { return ''; }
}

type ItemTag = Pick<InventoryItem, 'equipmentCode' | 'importedCode' | 'legacyCode' | 'currentCode'>;

export const normalizeTag = (code: string) => code.trim().normalize('NFKC').toLocaleLowerCase('vi');

export function matchesInventoryTag(item: ItemTag, tag: string): boolean {
  return Boolean(tag && ([item.equipmentCode, item.legacyCode, item.currentCode].includes(tag) || (item.importedCode && normalizeTag(item.importedCode) === normalizeTag(tag))));
}

export function exactInventoryCodes(items: ItemTag[], search: string): Set<string> {
  const tag = inventoryTagCode(search);
  if (!tag) return new Set();
  const exact = items.filter(item => matchesInventoryTag(item, tag));
  const matches = exact.length ? exact : items.filter(item => normalizeTag(item.equipmentCode) === normalizeTag(tag));
  return new Set(matches.map(item => item.equipmentCode));
}
