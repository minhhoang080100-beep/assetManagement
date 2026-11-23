const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export const APPROVAL_SCOPES = Object.freeze([
  'PROCUREMENT',
  'REPAIR',
  'MAINTENANCE',
  'DISPOSAL',
]);
const APPROVAL_SCOPE_SET = new Set(APPROVAL_SCOPES);

function parseDelegationBoundary(value, endOfDay) {
  if (!value) return undefined;
  if (value instanceof Date) return new Date(value.getTime());
  const normalized = String(value).trim();
  if (!DATE_ONLY_PATTERN.test(normalized)) return new Date(normalized);
  const time = endOfDay ? '23:59:59.999' : '00:00:00.000';
  return new Date(`${normalized}T${time}+07:00`);
}

export function normalizeDelegation(value) {
  if (!value) return undefined;
  return {
    isActive: value.isActive,
    reference: value.reference || undefined,
    validFrom: parseDelegationBoundary(value.validFrom, false),
    validUntil: parseDelegationBoundary(value.validUntil, true),
    scopes: value.scopes || [],
  };
}

function isValidDate(value) {
  return value instanceof Date && Number.isFinite(value.getTime());
}

export function delegationValidationErrors(delegation) {
  const errors = [];
  if (!delegation?.isActive) return ['Ủy quyền chưa kích hoạt'];
  if (!String(delegation.reference || '').trim()) errors.push('thiếu số/văn bản ủy quyền');

  const validFrom = parseDelegationBoundary(delegation.validFrom, false);
  const validUntil = parseDelegationBoundary(delegation.validUntil, true);
  if (!isValidDate(validFrom)) errors.push('validFrom không hợp lệ');
  if (!isValidDate(validUntil)) errors.push('validUntil không hợp lệ');
  if (isValidDate(validFrom) && isValidDate(validUntil) && validFrom > validUntil) {
    errors.push('validFrom sau validUntil');
  }

  const scopes = Array.isArray(delegation.scopes) ? delegation.scopes : [];
  if (scopes.length === 0) errors.push('không có phạm vi');
  if (new Set(scopes).size !== scopes.length) errors.push('phạm vi bị lặp');
  if (scopes.some((scope) => !APPROVAL_SCOPE_SET.has(scope))) errors.push('có phạm vi không hợp lệ');
  return errors;
}

export function isDelegationActiveForScope(delegation, scope, at = new Date()) {
  if (!APPROVAL_SCOPE_SET.has(scope)) return false;
  if (delegationValidationErrors(delegation).length > 0) return false;
  const validFrom = parseDelegationBoundary(delegation.validFrom, false);
  const validUntil = parseDelegationBoundary(delegation.validUntil, true);
  return validFrom <= at
    && validUntil >= at
    && delegation.scopes.includes(scope);
}

export function canUserApproveScope(user, scope, at = new Date()) {
  if (!APPROVAL_SCOPE_SET.has(scope) || !user || user.isActive === false) return false;
  if (user.role === 'DIRECTOR') return true;
  return user.role === 'DEPUTY_DIRECTOR'
    && isDelegationActiveForScope(user.approvalDelegation, scope, at);
}

export function isWorkflowApprover(user, at = new Date()) {
  if (!user || user.isActive === false) return false;
  if (user.role === 'DIRECTOR') return true;
  if (user.role !== 'DEPUTY_DIRECTOR') return false;
  return APPROVAL_SCOPES.some((scope) => (
    isDelegationActiveForScope(user.approvalDelegation, scope, at)
  ));
}

export const delegationInternals = {
  parseDelegationBoundary,
};
