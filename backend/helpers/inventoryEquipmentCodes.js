import Equipment from '../models/Equipment.js';

// Signed reports, ledger links and persisted counts keep the number recorded
// when the inventory was opened. Only the response gains a second scan key.
export async function addCurrentInventoryCodes(reports, session = null) {
  const items = reports.flatMap(report => report.items ?? []).filter(item =>
    item.equipmentCode && !item.legacyCode && !/^CNT-TB-[A-Z0-9]+-[A-Z0-9]+-\d+$/.test(item.equipmentCode));
  if (!items.length) return;
  const codes = [...new Set(items.map(item => item.equipmentCode))];
  const assets = await Equipment.find({ legacyCode: { $in: codes } }).select('code legacyCode').session(session).lean();
  const byOldCode = new Map(assets.map(asset => [asset.legacyCode, asset]));
  for (const item of items) {
    const asset = byOldCode.get(item.equipmentCode);
    if (asset && (!item.equipmentId || String(item.equipmentId) === String(asset._id))) item.currentCode = asset.code;
  }
}
