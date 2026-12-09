import { z } from 'zod';
import { inventoryProductGroups } from './inventoryProductGroups.js';

const normalize = value => String(value || '').normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('vi');
const label = z.string().trim().min(1).max(300);
const reason = z.string().trim().min(1).max(1500);
const revision = z.number().int().min(0);
const point = z.object({ key: label, countedAt: z.iso.datetime({ offset: true }) }).strict();
export const addReconciliationSchema = z.object({
  revision, caseKey: label, reference: label, line: label, evidence: reason, movedAt: z.iso.datetime({ offset: true }),
  arrivedAt: z.iso.datetime({ offset: true }).optional(),
  source: point, destination: point, quantity: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
}).strict();
export const voidReconciliationSchema = z.object({ revision, reason }).strict();
export const movementNoticeSchema = z.object({ revision, description: z.string().trim().min(1).max(1000) }).strict();
export const reviewMovementSchema = z.object({
  revision, caseKey: label, outcome: z.enum(['adjusted', 'unaffected']), evidence: reason,
}).strict();
const conflict = msg => Object.assign(new Error(msg), { statusCode: 409 });

export function signedGroupLocations(campaign, reports) {
  const roomReports = new Map(reports.filter(r => r.status === 'Hoàn tất' && String(r.campaignId) === String(campaign._id)).map(r => [String(r._id), r]));
  const options = [];
  for (const room of campaign.rooms) {
    const reportId = String(room.reportId);
    const report = roomReports.get(reportId);
    if (!report) continue;
    const siblingCount = campaign.rooms.filter(r => String(r.reportId) === reportId).length;
    const add = (groupKey, name, specs, unit, raw, recordedAt) => {
      if (!Number.isSafeInteger(raw) || raw < 0 || !recordedAt) return;
      options.push({ key: String(room._id) + '/' + groupKey, groupKey, roomId: String(room._id), reportId, department: room.department,
        location: room.location, name, specs, unit, raw, recordedAt });
    };
    for (const group of inventoryProductGroups(report)) {
      if (group.countPolicy === 'individual') continue;
      const count = siblingCount === 1 ? group.count : group.locationCounts?.find(r => r.location === room.location);
      if (count) add(group.key, group.name, group.specs, group.count?.unit, count.actualQuantity, count.checkedAt);
    }
    // A standalone bulk ledger has a room witness only in single-room reports.
    if (siblingCount === 1) for (const line of report.quantityLines || []) {
      if (line.mode === 'bulk' && line.confirmed) add('ledger-' + line._id, line.name, '', line.unit, line.countedQuantity, line.checkedAt);
    }
  }
  return options;
}

export function reconciliationTotals(entries) {
  const groups = new Map();
  for (const entry of entries.filter(row => !row.voidedAt)) {
    for (const point of [entry.source, entry.destination]) {
      const group = groups.get(point.key) || { key: point.key, location: point.location, department: point.department,
        name: point.name, specs: point.specs, groupKey: point.groupKey, reportId: point.reportId, raw: point.raw, delta: 0 };
      group.delta += point.delta;
      group.atCutoff = group.raw + group.delta;
      if (!Number.isSafeInteger(group.atCutoff)) throw conflict('Số lượng quy về mốc vượt phạm vi lưu trữ.');
      groups.set(group.key, group);
    }
  }
  const rows = [...groups.values()];
  if (rows.some(row => row.atCutoff < 0)) throw conflict('Các điều chỉnh làm số lượng tại mốc âm. Hãy đối chiếu lại số đếm và chứng từ.');
  return rows;
}

export function buildReconciliation(campaign, options, input, actor, now = new Date()) {
  const active = (campaign.reconciliations || []).filter(e => !e.voidedAt);
  if (active.some(e => normalize(e.reference) === normalize(input.reference) && normalize(e.line) === normalize(input.line))) {
    throw conflict('Dòng chứng từ này đã dùng để điều chỉnh kỳ kiểm kê.');
  }
  const movedAt = new Date(input.movedAt);
  const arrivedAt = input.arrivedAt ? new Date(input.arrivedAt) : movedAt;
  if (arrivedAt < movedAt || arrivedAt <= campaign.openedAt || arrivedAt > now) throw conflict('Giờ nhận phải từ lúc giao, sau mốc danh mục và đến hiện tại.');
  function resolve(selection, direction, eventTime) {
    const row = options.find(r => r.key === selection.key);
    if (!row) throw conflict('Cần chọn số đếm theo nhóm đã ký, xác định được vị trí và thời điểm ghi.');
    const countedAt = new Date(selection.countedAt);
    if (countedAt < campaign.openedAt || countedAt > new Date(row.recordedAt) || countedAt.getTime() === eventTime.getTime()) {
      throw conflict('Giờ đếm phải từ lúc mở kỳ đến lúc lưu số đếm và phải phân biệt được trước hoặc sau lúc giao/nhận.');
    }
    for (const old of active.flatMap(entry => [entry.source, entry.destination])) {
      if (old.key === row.key && new Date(old.countedAt).getTime() !== countedAt.getTime()) throw conflict('Các chứng từ cùng dòng đếm phải dùng cùng thời điểm thực đếm.');
    }
    return { ...row, countedAt, delta: eventTime > campaign.openedAt && eventTime < countedAt ? direction * input.quantity : 0 };
  }
  const source = resolve(input.source, 1, movedAt), destination = resolve(input.destination, -1, arrivedAt);
  if (source.roomId === destination.roomId) throw conflict('Cần hai vị trí vật lý khác nhau.');
  if (normalize(source.name) !== normalize(destination.name) || normalize(source.specs) !== normalize(destination.specs)
    || (source.unit && destination.unit && normalize(source.unit) !== normalize(destination.unit))) {
    throw conflict('Tên, quy cách hoặc đơn vị của hai dòng chưa khớp. Hãy đối chiếu danh mục trước.');
  }
  const entry = { caseKey: input.caseKey, reference: input.reference, line: input.line, evidence: input.evidence, quantity: input.quantity,
    source, destination, movedAt, arrivedAt, inTransitAtCutoff: movedAt <= campaign.openedAt && campaign.openedAt < arrivedAt ? input.quantity : 0,
    recordedBy: actor.username, recordedAt: now };
  reconciliationTotals([...active, entry]);
  return entry;
}
