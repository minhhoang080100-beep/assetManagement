import { getIctYear } from './workflowDates.js';
export { getIctYear } from './workflowDates.js';

export function getMaintenancePlanningDeadline(planYear) {
  return new Date(Date.UTC(Number(planYear), 2, 31, 16, 59, 59, 999));
}

export function requiresLateMaintenanceReason(planYear, now = new Date()) {
  const year = Number(planYear);
  return year <= getIctYear(now) && now.getTime() > getMaintenancePlanningDeadline(year).getTime();
}
