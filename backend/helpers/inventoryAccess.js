import { addCurrentInventoryCodes } from './inventoryEquipmentCodes.js';
import { departmentScopedQuery, isHcth } from './accessControl.js';
import { passwordVersionFilter } from './passwordVersion.js';
import { archivedRecordView, custodyReadScope } from './inventoryCustody.js';
import User from '../models/User.js';
import { quantityLineViews } from './inventoryQuantities.js';
import { inventoryProductGroups } from './inventoryProductGroups.js';
import { missingInventoryInspectors } from './inventoryResults.js';

const counterRoles = ['USER', 'MANAGER'];
export const inventoryCandidateFilter = {
  role: { $in: counterRoles }, isActive: { $ne: false }, isNamedAccount: true,
  fullName: { $type: 'string', $regex: /\S/ }, department: { $type: 'string', $regex: /\S/ },
};

function isEligibleInventoryCounter(user) {
  return user.isNamedAccount === true && counterRoles.includes(user.role)
    && Boolean(user.id && user.fullName?.trim() && user.department?.trim());
}

// A new account owner or department needs a fresh assignment, even if the login name survives.
function inventoryAssignmentScope(user) {
  return { counters: { $elemMatch: {
    userId: user.id, identityVersion: user.inventoryIdentityVersion ?? 0, fullName: user.fullName, department: user.department,
  } } };
}

export function inventoryReadScope(user) {
  const department = departmentScopedQuery(user);
  if (!Object.hasOwn(department, 'department')) return {};
  // Old reports may span several units despite a single department in their header.
  const wholeUnit = user.department ? {
    ...department, items: { $not: { $elemMatch: { department: { $ne: user.department } } } },
  } : { _id: { $in: [] } };
  const ordinaryScope = custodyReadScope(user, wholeUnit, 'Hoàn tất');
  if (!isEligibleInventoryCounter(user)) return ordinaryScope;
  return { $or: [ordinaryScope, { status: 'Đang kiểm kê', ...inventoryAssignmentScope(user) }] };
}

export function inventoryCounterWriteScope(user) {
  if (isHcth(user)) return {};
  if (isEligibleInventoryCounter(user)) return { status: 'Đang kiểm kê', ...inventoryAssignmentScope(user) };
  throw Object.assign(new Error('Bạn chưa được phân công ghi kết quả kiểm kê.'), { statusCode: 403 });
}

export function inventoryReportView(report, user) {
  const { counters, completionToken, productCounts, roomProductCounts, ...record } = report;
  const hcth = isHcth(user);
  const assigned = isEligibleInventoryCounter(user) && counters?.some(
    counter => String(counter.userId) === user.id && counter.identityVersion === (user.inventoryIdentityVersion ?? 0)
      && counter.fullName === user.fullName && counter.department === user.department,
  );
  return {
    ...archivedRecordView(record, user, 'Hoàn tất', 5),
    ...(record.status === 'Đang kiểm kê' && {
      inventoryMode: 'quantity',
      missingInspectors: missingInventoryInspectors(report).map(({ kind, key, label }) => ({ kind, key, label })),
    }),
    quantityLines: quantityLineViews(report),
    productGroups: inventoryProductGroups(report).map(group => {
      if (!group.count) return group;
      const { actualQuantity, unit, inspectorName, checkedBy, checkedByName, checkedAt, note } = group.count;
      return { ...group, count: { actualQuantity, unit, inspectorName, checkedBy, checkedByName, checkedAt, note } };
    }),
    ...(hcth && { counters: counters || [] }),
    canRecord: record.status === 'Đang kiểm kê' && !completionToken && Boolean(hcth || assigned),
  };
}

export async function inventoryReportResponse(report, user) {
  await addCurrentInventoryCodes([report]);
  return inventoryReportView(report, user);
}

export function inventoryAttribution(user, submittedName, { requireInspector = true } = {}) {
  let inspectorName = submittedName;
  if (!isHcth(user)) {
    inspectorName = user.fullName.trim();
    if (submittedName !== undefined && submittedName !== inspectorName) {
      throw Object.assign(new Error('Người kiểm kê phải khớp với họ tên của tài khoản được phân công.'), { statusCode: 403 });
    }
  }
  if (requireInspector && !inspectorName?.trim()) {
    throw Object.assign(new Error('Cần nhập họ tên người trực tiếp kiểm kê.'), { statusCode: 400 });
  }
  return {
    ...(inspectorName && { inspectorName }),
    checkedBy: user.username, checkedById: user.id, checkedByName: user.fullName, checkedAt: new Date(),
  };
}

// A document write serializes permission-sensitive mutations against concurrent account changes.
export async function lockInventoryActor(user, session) {
  const result = await User.updateOne({
    _id: user.id, username: user.username, role: user.role, department: user.department,
    inventoryIdentityVersion: user.inventoryIdentityVersion || { $in: [0, null] },
    ...(!isHcth(user) && { isNamedAccount: true, fullName: user.fullName }),
    isActive: { $ne: false }, mustChangePassword: false, ...passwordVersionFilter(user.passwordVersion),
  }, { $inc: { approvalAuthorityRevision: 1 } }, { session, timestamps: false });
  if (!result.matchedCount) {
    throw Object.assign(new Error('Quyền kiểm kê của tài khoản vừa thay đổi. Vui lòng tải lại.'), { statusCode: 403 });
  }
}
