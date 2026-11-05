const ICT_OFFSET_MS = 7 * 60 * 60 * 1000;

export function getIctYear(value = new Date()) {
  return new Date(value.getTime() + ICT_OFFSET_MS).getUTCFullYear();
}

export function getMaintenancePlanningDeadline(planYear) {
  return new Date(Date.UTC(Number(planYear), 2, 31, 16, 59, 59, 999));
}

export function requiresLateMaintenanceReason(planYear, now = new Date()) {
  const year = Number(planYear);
  return year <= getIctYear(now) && now.getTime() > getMaintenancePlanningDeadline(year).getTime();
}
