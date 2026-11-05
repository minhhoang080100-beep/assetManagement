import type { ApprovalScope, AuthUser, UserRole } from './types';

export function isApproverRole(role?: UserRole | string): boolean {
  return role === 'DIRECTOR' || role === 'DEPUTY_DIRECTOR';
}

export function isHcthRole(role?: UserRole | string): boolean {
  return role === 'HCTH';
}

export function canApproveScope(user: Pick<AuthUser, 'role' | 'approvalDelegation'>, scope: ApprovalScope): boolean {
  if (user.role === 'DIRECTOR') return true;
  if (user.role !== 'DEPUTY_DIRECTOR') return false;
  const delegation = user.approvalDelegation;
  if (!delegation?.isActive || !delegation.scopes.includes(scope)) return false;
  const now = Date.now();
  if (delegation.validFrom && new Date(delegation.validFrom).getTime() > now) return false;
  if (delegation.validUntil && new Date(delegation.validUntil).getTime() < now) return false;
  return true;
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
