import { normalizeDelegation } from './delegation.js';

const scopeNames = { PROCUREMENT: 'Mua sắm', REPAIR: 'Sửa chữa', MAINTENANCE: 'Bảo dưỡng', DISPOSAL: 'Thanh lý' };
const fieldNames = { role: 'Vai trò', department: 'Đơn vị', active: 'Trạng thái', named: 'Tài khoản dùng riêng đã xác nhận', owner: 'Người đứng tên', delegation: 'Ủy quyền' };

export function accountAccessSnapshot(account) {
  const delegation = account.role === 'DEPUTY_DIRECTOR' && normalizeDelegation(account.approvalDelegation);
  const delegationDetails = delegation && [
    delegation.isActive ? 'Đang bật' : 'Chưa kích hoạt',
    delegation.reference,
    delegation.validFrom && (Number.isFinite(delegation.validFrom.getTime()) ? delegation.validFrom.toISOString() : 'Ngày bắt đầu không hợp lệ'),
    delegation.validUntil && (Number.isFinite(delegation.validUntil.getTime()) ? delegation.validUntil.toISOString() : 'Ngày kết thúc không hợp lệ'),
    delegation.scopes.map(scope => scopeNames[scope] || scope).sort().join(', '),
  ].filter(Boolean).join(' / ');
  return {
    role: account.role,
    department: account.department,
    named: account.isNamedAccount === true ? 'Có' : 'Không',
    owner: account.isNamedAccount === true || !['USER', 'MANAGER'].includes(account.role) ? account.fullName : 'Chưa xác nhận',
    active: account.isActive === false ? 'Đã khóa' : 'Hoạt động',
    delegation: delegationDetails || 'Không có',
  };
}

export function describeAccessChange(before, after, reason) {
  const changes = Object.entries(fieldNames)
    .filter(([field]) => before?.[field] !== after?.[field])
    .map(([field, label]) => label + ': ' + (before?.[field] ?? '—') + ' → ' + (after?.[field] ?? '—'));
  if (!changes.length) return '';
  if (!reason?.trim()) {
    throw Object.assign(new Error('Vui lòng ghi số văn bản hoặc lý do thay đổi quyền tài khoản.'), { statusCode: 400, expose: true });
  }
  return [...changes, 'Căn cứ: ' + reason.trim()].join('\n');
}
