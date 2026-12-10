import User from '../models/User.js';
import EquipmentDepartment from '../models/EquipmentDepartment.js';
import { FLAT_DEPARTMENTS } from './departments.js';

// An active operating unit can have a physical room before its first asset is transferred.
export async function inventoryDepartments(assetDepartments, session = null) {
  const units = await User.aggregate([
    { $match: { isActive: { $ne: false }, role: { $in: ['USER', 'MANAGER', 'HCTH'] }, department: { $type: 'string', $ne: '' } } },
    { $group: { _id: '$department' } },
  ]).session(session);
  const issuers = await EquipmentDepartment.distinct('department').session(session);
  return new Set([...FLAT_DEPARTMENTS, ...issuers, ...assetDepartments.filter(Boolean), ...units.map(unit => unit._id)]);
}
