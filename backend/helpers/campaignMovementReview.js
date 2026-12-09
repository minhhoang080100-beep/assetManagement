import { createHash } from 'node:crypto';
import { companyDay, movementError } from './assetMovement.js';
import Equipment from '../models/Equipment.js';
import { officialCodeFilter } from './equipmentIdentity.js';
import InventoryCampaign from '../models/InventoryCampaign.js';
import InventoryAudit from '../models/InventoryAudit.js';

// Serialize custody receipts with closing the affected campaign. When closing
// wins, a backdated receipt is appended as late evidence, away from signed totals.
export async function noteMovementReceipts(receipts, session) {
  const days = receipts.map(row => row.effectiveOn).sort();
  const departments = [...new Set(receipts.flatMap(row => [row.fromDepartment, row.toDepartment]))];
  const openBefore = new Date(days.at(-1) + 'T23:59:59.999+07:00');
  const closedAfter = new Date(days[0] + 'T00:00:00+07:00');
  const scope = { 'rooms.department': { $in: departments }, openedAt: { $lte: openBefore } };
  await InventoryCampaign.updateMany({ ...scope, closedAt: null }, { $inc: { reconciliationRevision: 1 } }, { session, timestamps: false });
  const closed = await InventoryCampaign.find({ ...scope, closedAt: { $gte: closedAfter } })
    .select('rooms openedAt closedAt').session(session).lean();
  for (const campaign of closed) {
    const roomUnits = new Set(campaign.rooms.map(room => room.department));
    const candidates = receipts.filter(row => row.effectiveOn >= companyDay(campaign.openedAt) && row.effectiveOn <= companyDay(campaign.closedAt)
      && (roomUnits.has(row.fromDepartment) || roomUnits.has(row.toDepartment)));
    if (!candidates.length) continue;
    const reports = await InventoryAudit.find({ campaignId: campaign._id, _id: { $in: campaign.rooms.map(r => r.reportId) } })
      .select('items.equipmentCode items.countPolicy').session(session).lean();
    const groupCodes = new Set(reports.flatMap(r => r.items.filter(i => i.countPolicy !== 'individual').map(i => i.equipmentCode)));
    const relevant = candidates.filter(row => groupCodes.has(row.equipmentCode) || groupCodes.has(row.legacyCode));
    if (relevant.length) await InventoryCampaign.updateOne({ _id: campaign._id }, { $push: { lateMovementNotices: { $each: relevant } } }, { session, timestamps: false });
  }
}

export async function movementCases(campaign, reports, session) {
  if (campaign.closedAt) return campaign.closedMovementCases || [];
  const departments = new Set(campaign.rooms.map(room => room.department));
  const codes = reports.flatMap(report => report.items.filter(i => i.countPolicy !== 'individual').map(i => i.equipmentCode));
  const lower = companyDay(campaign.openedAt), upper = companyDay();
  const options = new Map();
  if (codes.length) {
    const assets = await Equipment.find({ ...officialCodeFilter({ $in: codes }), assetMovements: { $elemMatch: {
      status: 'received', effectiveOn: { $gte: lower, $lte: upper },
    } } }).select('code assetMovements').session(session || null).lean();
    for (const asset of assets) {
      for (const move of asset.assetMovements || []) {
        if (move.status !== 'received' || move.effectiveOn < lower || move.effectiveOn > upper
          || (!departments.has(move.fromDepartment) && !departments.has(move.toDepartment))) continue;
        const identity = JSON.stringify([move.batchId || move.reference, move.effectiveOn, move.fromDepartment, move.toDepartment]);
        const option = options.get(identity) || { ids: [], label: move.reference + ' · ' + move.effectiveOn + ' · ' + move.fromDepartment + ' → ' + move.toDepartment };
        option.ids.push(String(move._id));
        options.set(identity, option);
      }
    }
  }
  return [
    ...[...options.entries()].map(([identity, option]) => ({ key: createHash('sha256').update(identity).digest('hex'),
      fingerprint: createHash('sha256').update(JSON.stringify(option.ids.sort())).digest('hex'),
      description: option.label + ' · ' + option.ids.length + ' mã trong phạm vi' })),
    ...(campaign.movementNotices || []).map(note => ({ key: String(note._id), description: note.description })),
  ];
}

export async function assertCampaignMovementReview(campaign, reports, session) {
  const cases = await movementCases(campaign, reports, session);
  const pending = cases.filter(entry => !(campaign.movementReviews || []).some(review => review.key === entry.key && review.fingerprint === entry.fingerprint));
  if (pending.length) throw movementError(409, 'Còn ' + pending.length + ' biến động thiết bị đếm nhóm chờ HCTH đối chiếu với mốc lấy danh mục.');
  campaign.closedMovementCases = cases;
}
