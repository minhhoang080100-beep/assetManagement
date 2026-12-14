import mongoose from 'mongoose';
import Equipment from '../models/Equipment.js';
import { movementState } from './assetMovement.js';
import { conditionRegisterReceiptId, equipmentDraftId } from './importConditionDrafts.js';

const coveredSites = new Map([['cửa lò', 'CL'], ['cl', 'CL'], ['bến thủy', 'BT'], ['bt', 'BT']]);
const transferQuery = { assetMovements: { $elemMatch: { kind: 'transfer', status: 'received',
  effectiveOn: { $gte: '2026-01-01', $lte: '2026-12-31' } } } };
const assetFields = 'name code department purchaseYear status archivedAt assetProfile.values.observedLocation assetMovements';
const siteOf = department => coveredSites.get(department?.split(/[-–—]/u, 1)[0].normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('vi'));

// A transfer receipt establishes membership for a device arriving after the original import.
// Read-only visits use the receipt directly; only an actual review needs a stored override.
function receivedDraft(asset) {
  const move = asset.assetMovements?.find(m => m.kind === 'transfer' && m.status === 'received'
    && m.effectiveOn >= '2026-01-01' && m.effectiveOn <= '2026-12-31' && siteOf(m.toDepartment));
  if (!move) return null;
  return { _id: equipmentDraftId(asset._id), equipmentId: asset._id, kind: 'equipment', period: 2026,
    site: siteOf(move.toDepartment), department: move.toDepartment, name: asset.name, code: asset.code,
    basis: 'unresolved', previousPercent: null, suggestedPercent: null, sourcePercent: null,
    sourceRef: `Phiếu điều chuyển ${move.reference} · ${move.effectiveOn}`, note: '', needsReview: true,
    holdSuggestion: false, manualPercent: null, omitPercent: false, reviewNote: '', revision: 0 };
}

export async function annualAssets(ids, { includeTransfers = false } = {}) {
  const filter = { _id: { $in: ids } };
  return Equipment.find(includeTransfers ? { $or: [filter, transferQuery] } : filter).select(assetFields).lean();
}

export async function incomingDrafts(filter = {}) {
  const assets = await Equipment.find({ ...filter, ...transferQuery }).select(assetFields).lean();
  return transferDraftsFor(assets);
}

export async function transferDraftsFor(assets) {
  const drafts = assets.map(receivedDraft).filter(Boolean);
  if (!drafts.length) return [];
  const initialized = await mongoose.connection.db.collection('release_migrations')
    .findOne({ _id: conditionRegisterReceiptId }, { projection: { _id: 1 } });
  return initialized ? drafts : [];
}

export function currentEstimate(row, asset) {
  let { basis = null, suggestedPercent = null } = row;
  if (asset) {
    if (asset.purchaseYear === row.period) {
      basis = 'purchased';
      suggestedPercent = 100;
    } else if (asset.purchaseYear > row.period) {
      basis = 'unresolved';
      suggestedPercent = null;
    } else if (basis === 'purchased') {
      basis = row.previousPercent == null ? 'unresolved' : null;
      suggestedPercent = row.previousPercent == null ? null : Math.max(0, +(row.previousPercent - 10).toFixed(6));
    }
  }
  return { basis, suggestedPercent };
}

export function inventoryCondition(row, asset) {
  const { basis, suggestedPercent } = currentEstimate(row, asset);
  const baseline = { period: row.period, previousPercent: row.previousPercent ?? null, basis };
  if (row.omitPercent) return { ...baseline, percent: null, source: 'omitted' };
  if (row.manualPercent != null) return { ...baseline, percent: row.manualPercent, source: 'manual' };
  if (row.sourcePercent != null) return { ...baseline, percent: row.sourcePercent, source: 'recorded' };
  if (!row.holdSuggestion && suggestedPercent != null) return { ...baseline, percent: suggestedPercent, source: 'estimated' };
  return { ...baseline, percent: null, source: 'unresolved' };
}

export function annualRecord(row, asset) {
  const current = currentEstimate(row, asset);
  const loan = asset && movementState(asset).loan;
  return { ...row, currentBasis: current.basis, currentSuggestedPercent: current.suggestedPercent,
    currentDepartment: asset?.department ?? null, currentCode: asset?.code ?? null, currentName: asset?.name ?? null,
    borrowedBy: loan?.toDepartment ?? null, observedLocation: asset?.assetProfile?.values?.observedLocation ?? null,
    retired: Boolean(asset?.archivedAt || asset?.status === 'Thanh lý') };
}
