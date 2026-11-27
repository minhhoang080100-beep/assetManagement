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
