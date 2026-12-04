import { canUserApproveScope, isWorkflowApprover } from './delegation.js';

export const APPROVER_ROLES = ['DIRECTOR', 'DEPUTY_DIRECTOR'];
export const HCTH_ROLE = 'HCTH';

export function isApprover(user, at = new Date()) {
  return isWorkflowApprover(user, at);
}

/**
 * ADMIN was historically used for both system administration and HCTH work.
 * Keep that mapping during migration, then set HCTH_LEGACY_ADMIN_COMPAT=false
 * after at least one HCTH account has been provisioned.
 */
export function isHcth(user) {
  if (user?.role === HCTH_ROLE) return true;
  return user?.role === 'ADMIN' && process.env.HCTH_LEGACY_ADMIN_COMPAT === 'true';
}

export function canReadWorkflow(user, scope) {
  return isHcth(user) || canUserApproveScope(user, scope);
}

export function isPrivileged(user, scope) {
  return user?.role === 'ADMIN' || isHcth(user)
    || (user?.role === 'DIRECTOR' && user.isActive !== false)
    || canUserApproveScope(user, scope);
}

export function departmentScopedQuery(user, scope) {
  if (isPrivileged(user, scope)) return {};
  return { department: user?.department || { $in: [] } };
}

export function canAccessDepartment(user, department, scope) {
  if (isPrivileged(user, scope)) return true;
  return Boolean(department) && department === user?.department;
}

export function forbid(res, message = 'Bạn không có quyền thực hiện thao tác này.') {
  return res.status(403).json({ message });
}

export function requireHcth(req, res, next) {
  if (!isHcth(req.user)) return forbid(res, 'Chỉ bộ phận HCTH được thực hiện thao tác nghiệp vụ này.');
  next();
}
