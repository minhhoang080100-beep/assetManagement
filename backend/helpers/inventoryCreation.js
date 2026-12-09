import { createHash } from 'node:crypto';

export function normalizedInventoryPeriod(period) {
  return String(period ?? '').normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('vi');
}

// A campaign starts one report per department and selection. Each signed
// report can then have one explicit successor. Titles and catalog changes do
// not change the identity of a request retried after its response was lost.
export function inventoryCreationIdentity(department, period, equipmentCodes, recountOf) {
  const digest = createHash('sha256').update(JSON.stringify([
    'inventory-creation-v1', department, normalizedInventoryPeriod(period),
    equipmentCodes ? [...equipmentCodes].sort() : null, recountOf?.toLowerCase() ?? null,
  ])).digest('hex');
  // Use MongoDB's always-unique _id index. Keep the full digest alongside the
  // ObjectId to distinguish an unrelated existing record in a collision.
  return { id: digest.slice(0, 24), digest };
}

// A signed campaign report is tied to its original cutoff, including the accounting baseline.
// Physical observations must be taken again. Extras are linked only after they are seen again.
export function campaignRecountSnapshot(previous) {
  const items = previous.items.map(({ equipmentId, equipmentCode, importedCode, legacyCode, equipmentName, department, specs, serial, countPolicy,
    bookStatus, bookCondition, bookUpdatedAt }) => ({ equipmentId, equipmentCode, ...(importedCode && { importedCode }), ...(legacyCode && { legacyCode }), equipmentName, department, specs,
    serial, countPolicy, bookStatus, bookCondition, bookUpdatedAt, presence: 'unchecked' }));
  const quantityLines = previous.quantityLines?.map(({ _id, reference, name, unit, bookQuantity, mode, equipmentCodes }) =>
    ({ _id, reference, name, unit, bookQuantity, mode, equipmentCodes, extraIds: [], confirmed: false }));
  return { campaignId: previous.campaignId, fieldLocations: previous.fieldLocations, items, quantityLines };
}
