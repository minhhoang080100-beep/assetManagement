import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.js';
import { forbid, isHcth } from '../helpers/accessControl.js';
import { companyDay, movementState } from '../helpers/assetMovement.js';
import Equipment from '../models/Equipment.js';
import InventoryAudit from '../models/InventoryAudit.js';

const router = Router();
router.get('/', authMiddleware, async (req, res) => {
  if (!isHcth(req.user) && req.user.role !== 'DIRECTOR') return forbid(res);
  const at = new Date();
  const today = companyDay(at);
  const assets = await Equipment.find({ archivedAt: null, status: { $ne: 'Thanh lý' } })
    .select('code legacyCode name department custodianName assetMovements status purchaseYear price assetProfile.tagStatus assetProfile.values.tagLocation assetProfile.changes')
    .sort({ department: 1, name: 1, code: 1 }).lean();
  // Keep the latest dated individual observation. Counting a group cannot locate any one chair.
  const sightings = new Map();
  const reports = InventoryAudit.find({ items: { $elemMatch: { presence: 'found', observedLocation: { $type: 'string' } } } })
    .select('items.presence items.equipmentCode items.observedLocation items.checkedAt').lean().cursor();
  for await (const report of reports) {
    for (const item of report.items) {
      if (item.presence !== 'found' || !item.observedLocation || !item.checkedAt) continue;
      if (!sightings.has(item.equipmentCode) || item.checkedAt > sightings.get(item.equipmentCode).at) {
        sightings.set(item.equipmentCode, { location: item.observedLocation, at: item.checkedAt, reportId: report._id });
      }
    }
  }
  const rows = assets.map(asset => {
    const profile = asset.assetProfile;
    const evidence = new Map();
    for (const change of profile?.changes ?? []) {
      for (const field of change.fields) {
        if (!evidence.has(field.key) || change.observedOn >= evidence.get(field.key).observedOn) evidence.set(field.key, change);
      }
    }
    const verified = key => {
      const change = evidence.get(key);
      return asset[key] != null && change?.assessment === 'VERIFIED'
        && change.fields.some(field => field.key === key && field.after === String(asset[key]));
    };
    const { holder, loan, last, pending } = movementState(asset);
    const latest = sightings.get(asset.code);
    const previous = asset.legacyCode && sightings.get(asset.legacyCode);
    const sighting = previous && (!latest || previous.at > latest.at) ? previous : latest;
    const profileDate = evidence.get('tagLocation')?.observedOn;
    const tagLocation = profile?.values?.tagLocation;
    const dayOfSighting = sighting && companyDay(sighting.at);
    const useSighting = sighting && (!tagLocation || !profileDate || dayOfSighting >= profileDate);
    return { code: asset.code, legacyCode: asset.legacyCode, name: asset.name, department: asset.department, custodian: asset.custodianName, status: asset.status,
      holder: last ? holder : null, onLoan: Boolean(loan), due: loan?.dueOn, overdue: Boolean(loan?.dueOn && loan.dueOn < today),
      pendingHandover: Boolean(pending), verifiedTag: profile?.tagStatus === 'VERIFIED', verifiedYear: verified('purchaseYear'),
      verifiedPrice: verified('price') ? asset.price : null,
      location: useSighting ? sighting.location : tagLocation, seenOn: useSighting ? dayOfSighting : profileDate,
      reportId: useSighting ? sighting.reportId : undefined };
  });
  res.json({ at, rows });
});
export default router;
