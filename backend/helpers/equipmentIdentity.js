import { createHash } from 'node:crypto';

export function normalizeEquipmentCode(value) {
  return String(value || '').normalize('NFKC').trim().toLocaleLowerCase('vi');
}

export function importedEquipmentId(sourceCode) {
  const key = ['catalog-source', normalizeEquipmentCode(sourceCode)];
  return createHash('sha256').update(JSON.stringify(key)).digest('hex').slice(0, 24);
}

// An exact primary code keeps older labels that differ only in case distinct.
// Imports have one permanent ID per normalized source code, including after transfers.
export function equipmentTagFilter(code) {
  return { $or: [{ code }, { _id: importedEquipmentId(code), importedCode: { $exists: true } }] };
}

export function matchesEquipmentTag(code, importedCode, tag) {
  return Boolean(tag && (code === tag || (importedCode && normalizeEquipmentCode(importedCode) === normalizeEquipmentCode(tag))));
}
