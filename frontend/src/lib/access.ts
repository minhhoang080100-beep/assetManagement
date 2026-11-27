import type { ApprovalScope, AuthUser, UserRole } from './types';

export function isApproverRole(role?: UserRole | string): boolean {
  return role === 'DIRECTOR' || role === 'DEPUTY_DIRECTOR';
}

export function isHcthRole(role?: UserRole | string): boolean {
  return role === 'HCTH';
}

export function isAccountingCustodian(user: Pick<AuthUser, 'role' | 'department'>): boolean {
  return ['USER', 'MANAGER'].includes(user.role) && [
    'Văn phòng Cảng - Phòng Tài chính kế toán', 'Cửa Lò - Phòng Kế toán tổng hợp', 'Bến Thủy - Phòng Kế toán nghiệp vụ',
  ].includes(user.department);
}

export function canApproveScope(user: Pick<AuthUser, 'role' | 'approvalDelegation'>, scope: ApprovalScope): boolean {
  if (user.role === 'DIRECTOR') return true;
  if (user.role !== 'DEPUTY_DIRECTOR') return false;
  const delegation = user.approvalDelegation;
  if (!delegation?.isActive
    || !delegation.reference?.trim()
    || !delegation.validFrom
    || !delegation.validUntil
    || !delegation.scopes.includes(scope)) return false;
  const now = Date.now();
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/;
  const validFrom = new Date(dateOnly.test(delegation.validFrom)
    ? `${delegation.validFrom}T00:00:00.000+07:00`
    : delegation.validFrom).getTime();
  const validUntil = new Date(dateOnly.test(delegation.validUntil)
    ? `${delegation.validUntil}T23:59:59.999+07:00`
    : delegation.validUntil).getTime();
  return Number.isFinite(validFrom)
    && Number.isFinite(validUntil)
    && validFrom <= validUntil
    && validFrom <= now
    && validUntil >= now;
}

export function getRoleName(role: UserRole | string): string {
  switch (role) {
    case 'ADMIN': return 'Quản trị viên';
    case 'HCTH': return 'Nghiệp vụ HCTH';
    case 'MANAGER': return 'Quản lý';
    case 'USER': return 'Nhân viên';
    case 'DIRECTOR': return 'Tổng Giám Đốc';
    case 'DEPUTY_DIRECTOR': return 'Phó Tổng Giám Đốc';
    default: return role;
  }
}
