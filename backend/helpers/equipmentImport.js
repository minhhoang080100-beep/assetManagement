export function normalizeEquipmentCode(value) {
  return String(value || '').normalize('NFKC').trim().toLocaleLowerCase('vi');
}

export function findDuplicateEquipmentCodes(items) {
  const groups = new Map();
  for (const item of items) {
    const key = normalizeEquipmentCode(item?.code);
    if (!key) continue;
    const group = groups.get(key) || [];
    group.push(String(item.code).trim());
    groups.set(key, group);
  }
  return [...groups.values()].filter((group) => group.length > 1);
}

export function summarizeCodeConflicts(groups, limit = 10) {
  return groups
    .slice(0, limit)
    .map((group) => [...new Set(group)].join(' / '));
}
