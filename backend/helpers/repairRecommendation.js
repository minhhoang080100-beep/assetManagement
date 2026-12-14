import { createHash } from 'node:crypto';

export function recommendationRepairId(equipmentId, assessmentId) {
  return createHash('sha256').update(`assessment-repair:${equipmentId}:${assessmentId}`).digest('hex').slice(0, 24);
}

// A repair originates from a specific verified observation, even after later profile edits.
export function currentRepairRecommendation(asset) {
  if (asset.archivedAt || asset.status === 'Thanh lý' || asset.assetProfile?.values?.departmentRecommendation !== 'Sửa chữa') return null;
  const history = asset.assetProfile.changes || [];
  const changes = [...history].sort((a, b) =>
    String(a.observedOn).localeCompare(String(b.observedOn)) || new Date(a.recordedAt) - new Date(b.recordedAt));
  const entry = changes.findLast(change => change.fields?.some(field => field.key === 'departmentRecommendation'));
  if (!entry || entry.assessment !== 'VERIFIED' || (entry.equipmentDepartment && entry.equipmentDepartment !== asset.department)
    || !entry.fields.some(field => field.key === 'departmentRecommendation' && field.after === 'Sửa chữa')) return null;
  // Direct HCTH changes are append-only subdocuments without an _id. Use their
  // original (unsorted) position so later/backdated observations do not change the key.
  const id = entry.supplementId || createHash('sha256').update(JSON.stringify([
    'direct-profile-repair', String(asset._id), history.indexOf(entry), entry.recordedAt, entry.observedOn, entry.username,
  ])).digest('hex').slice(0, 24);
  const issue = [];
  for (const key of ['conditionNote', 'recommendationNote']) {
    const field = entry.fields.find(f => f.key === key);
    if (field?.after && !issue.includes(field.after)) issue.push(field.after);
  }
  const photos = entry.fields.filter(f => f.key === 'photo' && asset.assetProfile.photos?.includes(f.after)).map(f => f.after);
  return { id: String(id), expectedProfileRevision: asset.assetProfile.revision || 0,
    issue: issue.join('\n') || 'Phòng đề nghị sửa chữa ' + asset.name, photos: [...new Set(photos)],
    requesterName: entry.reportedByName || '', reportedDepartment: entry.reportedDepartment || asset.department,
    observedOn: entry.observedOn };
}
