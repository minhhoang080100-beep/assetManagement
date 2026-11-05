const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function parseDelegationBoundary(value, endOfDay) {
  if (!value) return undefined;
  if (!DATE_ONLY_PATTERN.test(value)) return new Date(value);
  const time = endOfDay ? '23:59:59.999' : '00:00:00.000';
  return new Date(`${value}T${time}+07:00`);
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
