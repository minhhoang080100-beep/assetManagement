import { z } from 'zod';
import { addRetentionYears } from './procurementNotice.js';

const central = 'Văn phòng Cảng - Phòng Tài chính kế toán';
const branchAccounting = new Map([
  ['Cửa Lò', 'Cửa Lò - Phòng Kế toán tổng hợp'],
  ['Bến Thủy', 'Bến Thủy - Phòng Kế toán nghiệp vụ'],
]);
const accountingUnits = new Set([central, ...branchAccounting.values()]);

const archiveText = z.string().trim().min(1).max(300);
export const handoffSchema = z.object({
  accountingDepartment: archiveText, signedReference: archiveText, hcthLocation: archiveText,
  signedCopyHandedOver: z.literal(true),
}).strict();
export const receiptSchema = z.object({ accountingLocation: archiveText, signedCopyReceived: z.literal(true) }).strict();

export function accountingDestinations(record) {
  const departments = [record.department, ...(record.items || []).map(item => item.department)];
  const units = new Set(departments.map(dept => String(dept || '').split(' - ')[0]));
  const branch = units.size === 1 && branchAccounting.get([...units][0]);
  return branch ? [central, branch] : [central];
}

export function isAccountingCustodian(user) {
  return ['USER', 'MANAGER'].includes(user?.role) && accountingUnits.has(user.department);
}

export function custodyReadScope(user, departmentScope, closedStatus) {
  if (!isAccountingCustodian(user)) return departmentScope;
  return { $or: [departmentScope, {
    status: closedStatus, 'custody.accountingDepartment': user.department, 'custody.sentAt': { $type: 'date' },
  }] };
}

export function archivedRecordView(record, user, closedStatus, years) {
  if (record.status !== closedStatus) return record;
  const { custody, ...businessRecord } = record;
  const canReadCustody = user.role === 'HCTH' || (isAccountingCustodian(user) && custody?.accountingDepartment === user.department);
  return { ...businessRecord,
    ...(canReadCustody && custody && { custody }),
    retentionUntil: record.retentionUntil ?? (record.completedDate ? addRetentionYears(record.completedDate, years) : undefined),
    ...(user.role === 'HCTH' && !record.custody && { accountingDestinations: accountingDestinations(record) }),
  };
}
