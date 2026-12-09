import { z } from 'zod';
import AssetLocation from '../models/AssetLocation.js';
import { companyDay } from './assetMovement.js';

export const locationId = z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9._-]{0,63}$/);
const name = z.string().trim().min(1).max(120);
const optionalName = z.string().trim().max(120).default('');
export const locationVersion = z.object({
  site: name, building: optionalName, floor: optionalName, room: name,
  reference: z.string().trim().min(1).max(300), effectiveOn: z.iso.date(), active: z.boolean(),
}).strict();
export const newLocation = locationVersion.extend({ id: locationId });
export const reviseLocation = locationVersion.extend({ expectedRevision: z.number().int().positive() });

export function locationAtDay(doc, on) {
  if (!doc) return null;
  let chosen;
  for (const entry of doc.versions) {
    if (entry.effectiveOn <= on && (!chosen || entry.effectiveOn >= chosen.effectiveOn)) chosen = entry;
  }
  if (!chosen) return null;
  const { site, building, floor, room, active, effectiveOn } = chosen;
  return { id: doc._id, label: [site, building, floor, room].filter(Boolean).join(' / '),
    site, building, floor, room, active, effectiveOn, revision: doc.revision };
}

export async function resolveAssetLocation(id, on = companyDay(), session) {
  if (!locationId.safeParse(id).success || !z.iso.date().safeParse(on).success) {
    throw Object.assign(new Error('Mã địa điểm hoặc ngày hiệu lực không hợp lệ.'), { statusCode: 400 });
  }
  const query = AssetLocation.findById(locationId.parse(id)).lean();
  if (session) query.session(session);
  const result = locationAtDay(await query, on);
  if (!result?.active) throw Object.assign(new Error('Địa điểm chưa có hiệu lực trong ngày được chọn.'), { statusCode: 400 });
  return result;
}
