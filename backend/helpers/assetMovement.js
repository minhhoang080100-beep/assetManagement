import { z } from 'zod';
import { isHcth, isPrivileged } from './accessControl.js';

const day = z.iso.date();
const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const department = z.string().trim().min(1).max(300);
export const createMovementSchema = z.object({
  kind: z.enum(['loan', 'return', 'transfer']),
  toDepartment: department.optional(),
  effectiveOn: day,
  dueOn: day.optional(),
  reference: z.string().trim().min(1).max(250),
  note: z.string().trim().max(1000).optional(),
  revision,
}).strict().superRefine((v, ctx) => {
  if ((v.kind === 'return') === Boolean(v.toDepartment)) {
    ctx.addIssue({ code: 'custom', path: ['toDepartment'], message: 'Cần chọn đúng đơn vị tiếp nhận.' });
  }
  if (v.dueOn && (v.kind !== 'loan' || v.dueOn < v.effectiveOn)) {
    ctx.addIssue({ code: 'custom', path: ['dueOn'], message: 'Hạn trả phải từ ngày giao mượn trở đi.' });
  }
});
export const decideMovementSchema = z.object({
  decision: z.enum(['receive', 'cancel']),
  note: z.string().trim().max(1000).optional(),
  revision,
}).strict().refine(v => v.decision !== 'cancel' || Boolean(v.note), 'Cần lý do khi hủy hoặc từ chối phiếu.');

const batchItems = z.array(z.object({
  code: z.string().trim().min(1).max(300), revision, fromDepartment: department,
}).strict()).min(1).max(100).refine(items => new Set(items.map(item => item.code)).size === items.length, 'Danh sách có mã tài sản lặp.');
export const transferBatchSchema = z.object({
  purpose: z.enum(['transfer', 'merger']), effectiveOn: day, toDepartment: department,
  reference: z.string().trim().min(1).max(250), note: z.string().trim().max(1000).optional(), items: batchItems,
}).strict();
export const receiveBatchSchema = z.object({ items: batchItems, note: z.string().trim().max(1000).optional() }).strict();

const dateFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' });
export const companyDay = (date = new Date()) => dateFormat.format(date);
export const movementError = (statusCode, message) => Object.assign(new Error(message), { statusCode });

export function custodyAtDay(user, asset, date) {
  if (!day.safeParse(date).success || date > companyDay()) throw movementError(400, 'Ngày tra cứu phải là một ngày hợp lệ đến hôm nay.');
  const at = (asset.assetMovements || []).findLast(m => m.status === 'received' && m.effectiveOn <= date);
  if (!at || !(isPrivileged(user) || [at.fromDepartment, at.toDepartment].includes(user.department))) return null;
  return {
    department: at.kind === 'loan' ? at.fromDepartment : at.toDepartment,
    holder: at.toDepartment, effectiveOn: at.effectiveOn, reference: at.reference,
    recordedAt: at.recordedAt, decidedAt: at.decidedAt,
  };
}

export function movementState(asset) {
  const rows = asset.assetMovements || [];
  const last = rows.findLast(m => m.status === 'received');
  const loan = last?.kind === 'loan' ? last : null;
  return { pending: rows.findLast(m => m.status === 'pending'), loan, holder: loan?.toDepartment || asset.department, last };
}

const isUnitActor = (user, dept) => (
  Boolean(dept) && user.department === dept && (isHcth(user) || ['USER', 'MANAGER'].includes(user.role))
);

export function movementReadScope(user) {
  if (isPrivileged(user)) return {};
  if (!user.department) return { _id: { $in: [] } };
  return { $or: [{ department: user.department }, { 'assetMovements.fromDepartment': user.department }, { 'assetMovements.toDepartment': user.department }] };
}

export function permittedMoves(user, asset) {
  const { pending, loan, holder } = movementState(asset);
  if (pending || asset.archivedAt || asset.status === 'Thanh lý' || !holder) return [];
  if (loan) return isUnitActor(user, holder) ? ['return'] : [];
  if (asset.workflowReservation?.workflowId || asset.status === 'Đang sửa chữa') return [];
  return [
    ...(isUnitActor(user, holder) ? ['loan'] : []),
    ...(isHcth(user) ? ['transfer'] : []),
  ];
}

export function decisionRights(user, movement) {
  if (movement.status !== 'pending') return { receive: false, cancel: false };
  const ownRecord = String(movement.createdBy.userId) === String(user.id);
  const recipient = isUnitActor(user, movement.toDepartment);
  return { receive: recipient && !ownRecord, cancel: recipient || (ownRecord && (isUnitActor(user, movement.fromDepartment) || isHcth(user))) };
}

export function buildMovement(asset, user, input, now = new Date()) {
  const { pending, holder, loan, last } = movementState(asset);
  if (pending) throw movementError(409, 'Thiết bị đang có phiếu giao nhận chờ xác nhận.');
  if (!permittedMoves(user, asset).includes(input.kind)) throw movementError(403, 'Tài khoản hoặc tình trạng thiết bị chưa cho phép lập phiếu này.');
  if (input.effectiveOn > companyDay(now) || (last && input.effectiveOn < last.effectiveOn)) {
    throw movementError(400, 'Ngày giao phải từ lần bàn giao đã nhận gần nhất đến hôm nay.');
  }
  const destination = input.kind === 'return' ? loan.fromDepartment : input.toDepartment;
  if (!destination || destination === holder) throw movementError(400, 'Đơn vị giao và nhận phải khác nhau.');
  return {
    kind: input.kind, fromDepartment: holder, toDepartment: destination,
    status: 'pending', effectiveOn: input.effectiveOn, dueOn: input.dueOn,
    reference: input.reference, note: input.note, createdBy: movementActor(user), recordedAt: now,
    ...(input.kind === 'return' && { loanId: loan._id }),
  };
}

export function movementActor(user) {
  return { userId: user.id, username: user.username, department: user.department };
}

export function movementView(user, asset, today = companyDay()) {
  const full = isPrivileged(user);
  const { loan, holder, pending, last } = movementState(asset);
  const maySeeCurrent = full || asset.department === user.department || holder === user.department
    || pending?.toDepartment === user.department;
  const movements = (asset.assetMovements || []).filter(m => full || m.fromDepartment === user.department || m.toDepartment === user.department);
  return {
    code: asset.code, name: asset.name, revision: asset.movementRevision || 0,
    ...(maySeeCurrent && { legacyCode: asset.legacyCode, importedCode: asset.importedCode, department: asset.department, holder, holderConfirmed: Boolean(last), dueOn: loan?.dueOn,
      onLoan: Boolean(loan), overdue: Boolean(loan?.dueOn && loan.dueOn < today) }),
    available: permittedMoves(user, asset),
    movements: movements.map(m => ({ ...m, ...decisionRights(user, m) })),
  };
}
