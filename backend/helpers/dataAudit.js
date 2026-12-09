import {
  canUserApproveScope,
  delegationValidationErrors,
} from './delegation.js';
import { REQUIRED_RELEASE_INDEXES, indexMatches } from './releaseIndexes.js';
import { missingProcurementContract, requiresProcurementContract } from './procurementContract.js';
import { CLOSED_MAINTENANCE_ITEMS } from './maintenanceStatus.js';

export const REVIEWED_PROCUREMENT_STATUSES = Object.freeze([
  'TGĐ phê duyệt', 'Đang thực hiện', 'Hoàn tất', 'Đã nhập kho',
]);

export const APPLICATION_DATABASE_AUDIT_CONFIRMATION = 'READ_ONLY_ONLY';

export const AUDIT_COLLECTIONS = Object.freeze({
  auditOutboxes: 'auditoutboxes',
  counters: 'counters',
  users: 'users',
  equipment: 'equipment',
  repairs: 'repairrequests',
  maintenance: 'maintenanceplans',
  disposals: 'disposalrequests',
  procurements: 'procurementrequests',
  procurementNotices: 'procurementnotices',
});

export const TRANSACTION_TOPOLOGIES = new Set([
  'ReplicaSetWithPrimary',
  'Sharded',
  'LoadBalanced',
]);

export const EXPECTED_UNIQUE_INDEXES = REQUIRED_RELEASE_INDEXES;

const ALLOWED_ROLES = new Set(['ADMIN', 'HCTH', 'MANAGER', 'USER', 'DIRECTOR', 'DEPUTY_DIRECTOR']);
const BCRYPT_HASH_FORMAT = /^\$2[ab]?\$(?:0[4-9]|[12]\d|3[01])\$[./A-Za-z0-9]{53}$/;
const REPAIRING_STATUS = 'Đang sửa chữa';
const ACTIVE_REPAIR_STATUSES = new Set(['Chờ duyệt', 'Đã tiếp nhận', 'TGĐ phê duyệt', 'Đang sửa chữa']);
const ACTIVE_MAINTENANCE_STATUSES = new Set(['Đang lập', 'Chờ duyệt', 'TGĐ phê duyệt']);
const RESERVED_MAINTENANCE_STATUSES = new Set(['Chờ duyệt', 'TGĐ phê duyệt']);
const ACTIVE_DISPOSAL_STATUSES = new Set(['Chờ duyệt', 'TGĐ phê duyệt']);

const normalize = (value) => String(value ?? '').trim().toLocaleLowerCase('vi-VN');
const hasText = (value) => String(value ?? '').trim().length > 0;
const toId = (value) => (value == null ? '' : String(value));
const isActiveUser = (user) => user?.isActive !== false;
const isArchived = (document) => Boolean(document?.archivedAt);

function safeDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function canApproveScopeAt(user, scope, now) {
  return canUserApproveScope(user, scope, now);
}

function groupDuplicates(values, keyOf) {
  const groups = new Map();
  for (const value of values) {
    const key = keyOf(value);
    if (!key) continue;
    const group = groups.get(key) || [];
    group.push(value);
    groups.set(key, group);
  }
  return [...groups.entries()]
    .filter(([, group]) => group.length > 1)
    .map(([key, group]) => ({ key, group }));
}

function addCheck(checks, {
  id,
  severity,
  issues,
  message,
  recommendedAction,
  sampleLimit,
  mapSample = (value) => value,
}) {
  const failed = issues.length > 0;
  checks.push({
    id,
    severity: failed ? severity : 'INFO',
    status: failed ? 'FAIL' : 'PASS',
    count: issues.length,
    message,
    recommendedAction: failed ? recommendedAction : undefined,
    samples: failed ? issues.slice(0, sampleLimit).map(mapSample) : [],
  });
}

function equipmentIdentifiers(asset) {
  return new Set([asset.code, asset.legacyCode, asset.importedCode].map(normalize).filter(Boolean));
}

function equipmentMaps(equipment) {
  const byId = new Map();
  const byCode = new Map();
  for (const asset of equipment) {
    byId.set(toId(asset._id), asset);
    for (const code of equipmentIdentifiers(asset)) {
      const matches = byCode.get(code) || [];
      matches.push(asset);
      byCode.set(code, matches);
    }
  }
  return { byId, byCode };
}

function resolveEquipmentLink(record, maps) {
  const equipmentId = toId(record.equipmentId);
  const equipmentCode = normalize(record.equipmentCode);
  const department = normalize(record.department);

  if (equipmentId) {
    const asset = maps.byId.get(equipmentId);
    if (!asset) return { kind: 'BROKEN_ID', reason: 'equipmentId không tồn tại' };
    const mismatches = [];
    if (equipmentCode && !equipmentIdentifiers(asset).has(equipmentCode)) mismatches.push('equipmentCode');
    if (department && normalize(asset.department) !== department) mismatches.push('department');
    return mismatches.length > 0
      ? { kind: 'MISMATCH', asset, reason: `Không khớp ${mismatches.join(', ')}` }
      : { kind: 'VALID', asset };
  }

  const codeMatches = maps.byCode.get(equipmentCode) || [];
  const exactMatches = department
    ? codeMatches.filter((asset) => normalize(asset.department) === department)
    : codeMatches;
  if (exactMatches.length === 1) return { kind: 'AUTO_CANDIDATE', asset: exactMatches[0] };
  if (exactMatches.length > 1) return { kind: 'CONFLICT', reason: 'Có nhiều tài sản cùng mã và đơn vị' };
  if (codeMatches.length > 0) return { kind: 'CONFLICT', reason: 'Mã tài sản tồn tại nhưng khác đơn vị' };
  return { kind: 'ORPHAN', reason: 'Không tìm thấy tài sản theo mã' };
}

function linkSample(issue) {
  return {
    recordId: toId(issue.recordId),
    itemId: toId(issue.itemId) || undefined,
    equipmentCode: issue.equipmentCode || undefined,
    department: issue.department || undefined,
    status: issue.status || undefined,
    reason: issue.reason,
    candidateEquipmentId: toId(issue.candidateEquipmentId) || undefined,
  };
}

export function retirementReviewRows(equipment, disposals) {
  const maps = equipmentMaps(equipment);
  const supported = new Set();
  for (const disposal of disposals) {
    if (disposal.status !== 'Đã thanh lý') continue;
    const link = resolveEquipmentLink(disposal, maps);
    if (link.kind === 'VALID' || link.kind === 'AUTO_CANDIDATE') supported.add(toId(link.asset._id));
  }
  return equipment.filter((asset) => asset.status === 'Thanh lý' && !isArchived(asset)
    && !supported.has(toId(asset._id)) && !asset.history?.some((event) => event.type === 'Thanh lý'))
    .map(({ _id, code, name, department }) => ({ equipmentId: toId(_id), code, name, department }))
    .sort((a, b) => (a.department || '').localeCompare(b.department || '', 'vi')
      || (a.code || '').localeCompare(b.code || '', 'vi'));
}

export function resolveAuditMongoUri(env = process.env) {
  if (hasText(env.AUDIT_MONGODB_URI)) return env.AUDIT_MONGODB_URI.trim();
  if (env.ALLOW_APPLICATION_DATABASE_AUDIT === APPLICATION_DATABASE_AUDIT_CONFIRMATION
    && hasText(env.MONGODB_URI)) return env.MONGODB_URI.trim();
  throw new Error(
    'Thiếu AUDIT_MONGODB_URI. Nếu chủ động audit MONGODB_URI hiện tại, '
    + `đặt ALLOW_APPLICATION_DATABASE_AUDIT=${APPLICATION_DATABASE_AUDIT_CONFIRMATION} cho đúng lần chạy này.`,
  );
}

export function analyzeDataAudit(snapshot, { now = new Date(), sampleLimit = 10 } = {}) {
  const users = snapshot.users || [];
  const equipment = snapshot.equipment || [];
  const repairs = snapshot.repairs || [];
  const maintenancePlans = snapshot.maintenancePlans || [];
  const disposals = snapshot.disposals || [];
  const procurements = snapshot.procurements || snapshot.rejectedProcurements || [];
  const rejectedProcurements = procurements.filter((item) => item.status === 'Từ chối');
  const procurementNotices = snapshot.procurementNotices || [];
  const auditOutboxPendingCount = Number(snapshot.auditOutboxPendingCount || 0);
  const collectionsPresent = new Set(snapshot.collectionsPresent || []);
  const indexes = snapshot.indexes || {};
  const indexReadErrors = new Set(snapshot.indexReadErrors || []);
  const checks = [];
  const maps = equipmentMaps(equipment);

  const activeUsers = users.filter(isActiveUser);
  const activeAdmins = activeUsers.filter((user) => user.role === 'ADMIN');
  addCheck(checks, {
    id: 'ACTIVE_SYSTEM_ADMIN',
    severity: 'BLOCKER',
    issues: activeAdmins.length > 0 ? [] : [{ reason: 'Không có ADMIN hoạt động' }],
    message: 'Database phải có ít nhất một tài khoản ADMIN hệ thống đang hoạt động.',
    recommendedAction: 'Tạo và kiểm thử một ADMIN hệ thống riêng trước khi đổi tài khoản nghiệp vụ sang HCTH.',
    sampleLimit,
  });

  const activeHcth = activeUsers.filter((user) => user.role === 'HCTH');
  addCheck(checks, {
    id: 'ACTIVE_HCTH',
    severity: 'BLOCKER',
    issues: activeHcth.length > 0 ? [] : [{ reason: 'Không có HCTH hoạt động' }],
    message: 'Database phải có ít nhất một tài khoản HCTH đang hoạt động.',
    recommendedAction: 'Chuyển tài khoản nghiệp vụ HCTH sang role HCTH sau khi đã có ADMIN hệ thống riêng.',
    sampleLimit,
  });

  addCheck(checks, {
    id: 'ACTIVE_PROCUREMENT_CONTRACT_DIRECTOR', severity: 'BLOCKER',
    issues: activeUsers.some((user) => user.role === 'DIRECTOR') ? [] : [{ reason: 'Thiếu Tổng giám đốc đang hoạt động' }],
    message: 'Cần Tổng giám đốc đang hoạt động để duyệt hợp đồng mua sắm từ 20.000.000 đồng.',
    recommendedAction: 'Quản trị viên tạo hoặc kích hoạt tài khoản Tổng giám đốc có thẩm quyền.',
    sampleLimit,
  });
  const approvalScopes = [
    { scope: 'PROCUREMENT', id: 'ACTIVE_PROCUREMENT_APPROVER', label: 'kế hoạch mua sắm' },
    { scope: 'REPAIR', id: 'ACTIVE_REPAIR_APPROVER', label: 'sửa chữa' },
    { scope: 'MAINTENANCE', id: 'ACTIVE_MAINTENANCE_APPROVER', label: 'bảo dưỡng' },
    { scope: 'DISPOSAL', id: 'ACTIVE_DISPOSAL_APPROVER', label: 'thanh lý' },
  ];
  for (const { scope, id, label } of approvalScopes) {
    const activeApprovers = activeUsers.filter((user) => canApproveScopeAt(user, scope, now));
    addCheck(checks, {
      id,
      severity: 'BLOCKER',
      issues: activeApprovers.length > 0
        ? []
        : [{ reason: `Không có người phê duyệt ${label} đang có thẩm quyền` }],
      message: `Database phải có ít nhất một TGĐ đang hoạt động hoặc PTGĐ có ủy quyền ${label} còn hiệu lực.`,
      recommendedAction: `Kích hoạt tài khoản TGĐ hoặc lập ủy quyền ${label} hợp lệ cho PTGĐ trước khi go-live.`,
      sampleLimit,
    });
  }

  const legacyHcthAdmins = activeAdmins.filter((user) => {
    const department = normalize(user.department);
    return normalize(user.username) === 'admin_hcth'
      || (department.includes('hành chính') && department.includes('tổng hợp'));
  });
  addCheck(checks, {
    id: 'LEGACY_HCTH_ADMIN_ROLE',
    severity: 'WARNING',
    issues: legacyHcthAdmins,
    message: 'Tài khoản nghiệp vụ HCTH không nên tiếp tục giữ role ADMIN.',
    recommendedAction: 'Xác minh ADMIN hệ thống riêng, sau đó chuyển các tài khoản này sang HCTH.',
    sampleLimit,
    mapSample: (user) => ({ username: user.username, role: user.role, department: user.department }),
  });

  const invalidRoleUsers = users.filter((user) => !ALLOWED_ROLES.has(user.role));
  addCheck(checks, {
    id: 'INVALID_USER_ROLE',
    severity: 'BLOCKER',
    issues: invalidRoleUsers,
    message: 'Mọi tài khoản phải dùng role được phần mềm hỗ trợ.',
    recommendedAction: 'Rà soát và ánh xạ role cũ sang role hợp lệ trước khi triển khai.',
    sampleLimit,
    mapSample: (user) => ({ username: user.username, role: user.role, isActive: user.isActive !== false }),
  });

  const duplicateUsernames = groupDuplicates(users, (user) => normalize(user.username));
  addCheck(checks, {
    id: 'DUPLICATE_NORMALIZED_USERNAME',
    severity: 'BLOCKER',
    issues: duplicateUsernames,
    message: 'Username không được trùng sau khi chuẩn hóa chữ thường và khoảng trắng.',
    recommendedAction: 'Đổi username trùng trước khi chuẩn hóa tài khoản hoặc index.',
    sampleLimit,
    mapSample: ({ key, group }) => ({ normalizedUsername: key, usernames: group.map((user) => user.username) }),
  });

  const invalidLoginRecords = activeUsers.filter((user) => (
    typeof user.username !== 'string' || !user.username || user.username.length > 100
    || user.username !== user.username.trim().toLowerCase()
    || typeof user.password !== 'string' || !BCRYPT_HASH_FORMAT.test(user.password)
  ));
  addCheck(checks, {
    id: 'INVALID_ACTIVE_LOGIN_RECORD',
    severity: 'BLOCKER',
    issues: invalidLoginRecords,
    message: 'Tài khoản đang hoạt động cần tên đăng nhập chuẩn hóa và mật khẩu lưu đúng định dạng bcrypt.',
    recommendedAction: 'Kiểm tra tên đăng nhập và cấp lại mật khẩu qua quy trình quản trị cho tài khoản bị ảnh hưởng.',
    sampleLimit,
    mapSample: (user) => ({ recordId: toId(user._id) }),
  });

  const duplicateActivePasswordHashes = groupDuplicates(
    activeUsers,
    (user) => (hasText(user.password) ? String(user.password) : ''),
  );
  addCheck(checks, {
    id: 'DUPLICATE_ACTIVE_PASSWORD_HASH',
    severity: 'BLOCKER',
    issues: duplicateActivePasswordHashes,
    message: 'Các tài khoản đang hoạt động không được dùng chung một password hash.',
    recommendedAction: 'Đặt mật khẩu tạm riêng cho từng tài khoản, chuyển qua kênh an toàn và buộc từng người đổi mật khẩu trước khi go-live.',
    sampleLimit,
    mapSample: ({ group }) => ({
      username: group.map((user) => user.username).filter(hasText).join(', '),
      count: group.length,
      reason: 'Nhiều tài khoản đang hoạt động có cùng password hash.',
    }),
  });

  const invalidPasswordVersions = users.filter(
    (user) => !Number.isInteger(user.passwordVersion) || user.passwordVersion < 0,
  );
  addCheck(checks, {
    id: 'INVALID_PASSWORD_VERSION',
    severity: 'BLOCKER',
    issues: invalidPasswordVersions,
    message: 'Mọi tài khoản phải có passwordVersion là số nguyên không âm.',
    recommendedAction: 'Khởi tạo passwordVersion hợp lệ, đặt mật khẩu tạm riêng và xác minh phiên cũ đã bị thu hồi trước khi go-live.',
    sampleLimit,
    mapSample: (user) => ({
      username: user.username,
      count: 1,
      reason: 'passwordVersion bị thiếu hoặc không phải số nguyên không âm.',
    }),
  });

  // Legacy rows without this field are unsafe too: the login route would not
  // know that their shared/temporary password still needs to be rotated.
  const pendingActivePasswordRotations = activeUsers.filter(
    (user) => user.mustChangePassword !== false,
  );
  addCheck(checks, {
    id: 'ACTIVE_USER_PASSWORD_ROTATION_PENDING',
    severity: 'BLOCKER',
    issues: pendingActivePasswordRotations,
    message: 'Không được go-live khi tài khoản đang hoạt động chưa xác nhận hoàn tất đổi mật khẩu.',
    recommendedAction: 'Yêu cầu từng người hoàn tất đổi mật khẩu riêng và đăng nhập lại trước khi go-live.',
    sampleLimit,
    mapSample: (user) => ({
      username: user.username,
      count: 1,
      reason: user.mustChangePassword === true
        ? 'Tài khoản chưa hoàn tất đổi mật khẩu bắt buộc.'
        : 'Tài khoản cũ thiếu cờ xác nhận trạng thái đổi mật khẩu.',
    }),
  });

  const invalidActiveDelegations = [];
  const unavailableDeputies = [];
  for (const user of users.filter((item) => isActiveUser(item) && item.role === 'DEPUTY_DIRECTOR')) {
    const delegation = user.approvalDelegation;
    if (!delegation?.isActive) {
      unavailableDeputies.push({ user, reason: 'Ủy quyền chưa kích hoạt' });
      continue;
    }
    const validFrom = safeDate(delegation.validFrom);
    const validUntil = safeDate(delegation.validUntil);
    const invalidReasons = delegationValidationErrors(delegation);
    if (invalidReasons.length > 0) {
      invalidActiveDelegations.push({ user, reason: invalidReasons.join('; ') });
      continue;
    }
    if (now < validFrom) unavailableDeputies.push({ user, reason: 'Ủy quyền chưa đến ngày hiệu lực' });
    else if (now > validUntil) unavailableDeputies.push({ user, reason: 'Ủy quyền đã hết hạn' });
  }
  addCheck(checks, {
    id: 'INVALID_ACTIVE_DEPUTY_DELEGATION',
    severity: 'BLOCKER',
    issues: invalidActiveDelegations,
    message: 'Ủy quyền PTGĐ đang bật phải có căn cứ, thời hạn và phạm vi hợp lệ.',
    recommendedAction: 'Sửa hồ sơ ủy quyền hoặc tắt ủy quyền cho đến khi đủ căn cứ.',
    sampleLimit,
    mapSample: ({ user, reason }) => ({ username: user.username, reason }),
  });
  addCheck(checks, {
    id: 'UNAVAILABLE_DEPUTY_DELEGATION',
    severity: 'WARNING',
    issues: unavailableDeputies,
    message: 'PTGĐ không có ủy quyền đang có hiệu lực sẽ không thể phê duyệt.',
    recommendedAction: 'Xác nhận đây là chủ ý hoặc cập nhật hồ sơ ủy quyền trước UAT.',
    sampleLimit,
    mapSample: ({ user, reason }) => ({ username: user.username, reason }),
  });

  const duplicateEquipmentCodes = groupDuplicates(equipment, (asset) => normalize(asset.code));
  addCheck(checks, {
    id: 'RETIRED_EQUIPMENT_WITHOUT_DISPOSAL_EVIDENCE',
    severity: 'WARNING',
    issues: retirementReviewRows(equipment, disposals),
    sampleLimit,
    message: 'Tài sản đang bị loại khỏi kiểm kê do trạng thái Thanh lý, chưa thấy phiếu hoàn tất khớp hoặc lịch sử thanh lý.',
    recommendedAction: 'Xuất --disposal-review và đối chiếu từng mã với chứng từ giấy trước khi xác nhận phạm vi kiểm kê.',
  });
  addCheck(checks, {
    id: 'DUPLICATE_NORMALIZED_EQUIPMENT_CODE',
    severity: 'BLOCKER',
    issues: duplicateEquipmentCodes,
    message: 'Mã tài sản không được trùng sau khi chuẩn hóa.',
    recommendedAction: 'Giải quyết mã trùng trước khi backfill liên kết nghiệp vụ.',
    sampleLimit,
    mapSample: ({ key, group }) => ({ normalizedCode: key, equipmentIds: group.map((asset) => toId(asset._id)) }),
  });

  const repairBlockers = [];
  const repairWarnings = [];
  const repairCandidates = [];
  for (const repair of repairs) {
    const active = ACTIVE_REPAIR_STATUSES.has(repair.status) && !isArchived(repair);
    const link = resolveEquipmentLink(repair, maps);
    if (link.kind === 'VALID') {
      if (active && (isArchived(link.asset) || link.asset.status === 'Thanh lý')) {
        repairBlockers.push({
          recordId: repair._id,
          equipmentCode: repair.equipmentCode,
          department: repair.department,
          status: repair.status,
          reason: 'Phiếu đang hoạt động nhưng tài sản đã thanh lý/lưu trữ',
        });
      }
      continue;
    }
    const issue = {
      recordId: repair._id,
      equipmentCode: repair.equipmentCode,
      department: repair.department,
      status: repair.status,
      reason: link.reason || 'Thiếu equipmentId',
      candidateEquipmentId: link.asset?._id,
    };
    if (link.kind === 'AUTO_CANDIDATE' && active) repairBlockers.push(issue);
    else if (link.kind === 'AUTO_CANDIDATE') repairCandidates.push(issue);
    else if (active) repairBlockers.push(issue);
    else repairWarnings.push(issue);
  }
  addCheck(checks, {
    id: 'REPAIR_EQUIPMENT_LINK_BLOCKER', severity: 'BLOCKER', issues: repairBlockers,
    message: 'Phiếu sửa chữa đang hoạt động phải liên kết nhất quán với tài sản còn hoạt động.',
    recommendedAction: 'Xử lý thủ công các liên kết xung đột/orphan trước khi chạy workflow.',
    sampleLimit, mapSample: linkSample,
  });
  addCheck(checks, {
    id: 'REPAIR_EQUIPMENT_BACKFILL_CANDIDATE', severity: 'WARNING', issues: repairCandidates,
    message: 'Một số phiếu sửa chữa cũ có thể backfill equipmentId theo mã và đơn vị duy nhất.',
    recommendedAction: 'Xuất kế hoạch migration, duyệt từng candidate rồi mới ghi dữ liệu.',
    sampleLimit, mapSample: linkSample,
  });
  addCheck(checks, {
    id: 'REPAIR_EQUIPMENT_LINK_LEGACY_WARNING', severity: 'WARNING', issues: repairWarnings,
    message: 'Phiếu sửa chữa lịch sử có liên kết tài sản chưa đầy đủ hoặc không nhất quán.',
    recommendedAction: 'Lưu bằng chứng và xử lý trong migration lịch sử.',
    sampleLimit, mapSample: linkSample,
  });

  const maintenanceBlockers = [];
  const maintenanceWarnings = [];
  const maintenanceCandidates = [];
  const duplicateMaintenanceItems = [];
  const missingScheduledDates = [];
  for (const plan of maintenancePlans) {
    const itemKeys = new Map();
    for (const item of plan.items || []) {
      const effectiveDepartment = item.department || plan.department;
      const active = ACTIVE_MAINTENANCE_STATUSES.has(plan.status)
        && !CLOSED_MAINTENANCE_ITEMS.includes(item.status) && !isArchived(plan);
      const identityKey = toId(item.equipmentId) || normalize(item.equipmentCode);
      if (identityKey) {
        const seen = itemKeys.get(identityKey) || [];
        seen.push(item);
        itemKeys.set(identityKey, seen);
      }
      if (active && !item.scheduledDate) {
        missingScheduledDates.push({
          recordId: plan._id, itemId: item._id, equipmentCode: item.equipmentCode,
          department: effectiveDepartment, status: plan.status, reason: 'Thiếu scheduledDate',
        });
      }
      const link = resolveEquipmentLink({ ...item, department: effectiveDepartment }, maps);
      if (link.kind === 'VALID') {
        if (active && (isArchived(link.asset) || link.asset.status === 'Thanh lý')) {
          maintenanceBlockers.push({
            recordId: plan._id, itemId: item._id, equipmentCode: item.equipmentCode,
            department: effectiveDepartment, status: plan.status,
            reason: 'Hạng mục đang hoạt động nhưng tài sản đã thanh lý/lưu trữ',
          });
        }
        continue;
      }
      const issue = {
        recordId: plan._id,
        itemId: item._id,
        equipmentCode: item.equipmentCode,
        department: effectiveDepartment,
        status: plan.status,
        reason: link.reason || 'Thiếu equipmentId',
        candidateEquipmentId: link.asset?._id,
      };
      if (link.kind === 'AUTO_CANDIDATE' && active) maintenanceBlockers.push(issue);
      else if (link.kind === 'AUTO_CANDIDATE') maintenanceCandidates.push(issue);
      else if (active) maintenanceBlockers.push(issue);
      else maintenanceWarnings.push(issue);
    }
    for (const [identity, items] of itemKeys.entries()) {
      if (items.length > 1) duplicateMaintenanceItems.push({
        recordId: plan._id,
        equipmentCode: items[0].equipmentCode,
        status: plan.status,
        reason: `Tài sản ${identity} lặp ${items.length} lần trong cùng kế hoạch`,
      });
    }
  }
  addCheck(checks, {
    id: 'MAINTENANCE_EQUIPMENT_LINK_BLOCKER', severity: 'BLOCKER', issues: maintenanceBlockers,
    message: 'Hạng mục bảo dưỡng đang hoạt động phải liên kết với tài sản hợp lệ.',
    recommendedAction: 'Xử lý liên kết xung đột/orphan trước khi tiếp tục kế hoạch.',
    sampleLimit, mapSample: linkSample,
  });
  addCheck(checks, {
    id: 'MAINTENANCE_EQUIPMENT_BACKFILL_CANDIDATE', severity: 'WARNING', issues: maintenanceCandidates,
    message: 'Một số hạng mục bảo dưỡng cũ có thể backfill equipmentId an toàn sau khi duyệt.',
    recommendedAction: 'Đưa candidate vào kế hoạch migration có kiểm soát.',
    sampleLimit, mapSample: linkSample,
  });
  addCheck(checks, {
    id: 'MAINTENANCE_EQUIPMENT_LINK_LEGACY_WARNING', severity: 'WARNING', issues: maintenanceWarnings,
    message: 'Hạng mục bảo dưỡng lịch sử có liên kết chưa đầy đủ.',
    recommendedAction: 'Rà soát khi chuẩn hóa dữ liệu lịch sử.',
    sampleLimit, mapSample: linkSample,
  });
  addCheck(checks, {
    id: 'DUPLICATE_MAINTENANCE_ASSET', severity: 'WARNING', issues: duplicateMaintenanceItems,
    message: 'Một tài sản không nên lặp trong cùng kế hoạch bảo dưỡng.',
    recommendedAction: 'Gộp hoặc giải trình các hạng mục trùng trước UAT.',
    sampleLimit, mapSample: linkSample,
  });
  addCheck(checks, {
    id: 'ACTIVE_MAINTENANCE_MISSING_DATE', severity: 'WARNING', issues: missingScheduledDates,
    message: 'Hạng mục bảo dưỡng đang hoạt động cần ngày dự kiến.',
    recommendedAction: 'Bổ sung scheduledDate trong bước migration kế hoạch.',
    sampleLimit, mapSample: linkSample,
  });

  const activeDisposals = disposals.filter((item) => ACTIVE_DISPOSAL_STATUSES.has(item.status));
  const disposalCanonicalIdentity = new Map();
  const disposalActiveIdentity = new Map();
  const disposalBlockers = [];
  const terminalDisposalBlockers = [];
  const disposalWarnings = [];
  const addDisposalIdentity = (groups, identity, disposal) => {
    if (!identity) return;
    const group = groups.get(identity) || [];
    group.push(disposal);
    groups.set(identity, group);
  };
  for (const disposal of disposals) {
    const active = ACTIVE_DISPOSAL_STATUSES.has(disposal.status);
    const link = resolveEquipmentLink(disposal, maps);
    const asset = link.asset;
    if (active) {
      const activeEquipmentId = toId(disposal.activeEquipmentId);
      const activeAsset = activeEquipmentId ? maps.byId.get(activeEquipmentId) : undefined;
      const normalizedEquipmentCode = normalize(disposal.equipmentCode);
      const canonicalIdentity = asset
        ? `canonical:id:${toId(asset._id)}`
        : normalizedEquipmentCode
          ? `canonical:code:${normalizedEquipmentCode}`
          : '';
      addDisposalIdentity(disposalCanonicalIdentity, canonicalIdentity, disposal);
      addDisposalIdentity(
        disposalActiveIdentity,
        activeEquipmentId ? `active:${activeEquipmentId}` : '',
        disposal,
      );
      if (!activeEquipmentId) {
        disposalBlockers.push({ recordId: disposal._id, equipmentCode: disposal.equipmentCode, status: disposal.status, reason: 'Hồ sơ active thiếu activeEquipmentId', candidateEquipmentId: asset?._id });
      } else if (!activeAsset) {
        disposalBlockers.push({ recordId: disposal._id, equipmentCode: disposal.equipmentCode, status: disposal.status, reason: 'activeEquipmentId không tồn tại trong danh mục tài sản' });
      } else if (asset && activeEquipmentId !== toId(asset._id)) {
        disposalBlockers.push({ recordId: disposal._id, equipmentCode: disposal.equipmentCode, status: disposal.status, reason: 'activeEquipmentId không khớp tài sản chuẩn đã phân giải', candidateEquipmentId: asset._id });
      }
      if (!toId(disposal.equipmentId)) {
        disposalBlockers.push({ recordId: disposal._id, equipmentCode: disposal.equipmentCode, status: disposal.status, reason: 'Hồ sơ active thiếu equipmentId', candidateEquipmentId: asset?._id });
      }
      if (!asset || ['BROKEN_ID', 'CONFLICT', 'ORPHAN', 'MISMATCH'].includes(link.kind)) {
        disposalBlockers.push({ recordId: disposal._id, equipmentCode: disposal.equipmentCode, department: disposal.department, status: disposal.status, reason: link.reason || 'Không liên kết được tài sản' });
      } else {
        if (isArchived(asset) || asset.status === 'Thanh lý') {
          disposalBlockers.push({ recordId: disposal._id, equipmentCode: disposal.equipmentCode, status: disposal.status, reason: 'Hồ sơ active trỏ tới tài sản đã thanh lý/lưu trữ' });
        }
        const canonicalMismatch = !equipmentIdentifiers(asset).has(normalize(disposal.equipmentCode))
          || normalize(disposal.equipmentName) !== normalize(asset.name)
          || normalize(disposal.department) !== normalize(asset.department);
        if (canonicalMismatch) {
          disposalWarnings.push({ recordId: disposal._id, equipmentCode: disposal.equipmentCode, status: disposal.status, reason: 'Tên/mã/đơn vị chưa khớp dữ liệu tài sản chuẩn', candidateEquipmentId: asset._id });
        }
      }
    } else {
      if (disposal.status === 'Đã thanh lý') {
        if (link.kind !== 'VALID' || !asset) {
          terminalDisposalBlockers.push({
            recordId: disposal._id,
            equipmentCode: disposal.equipmentCode,
            department: disposal.department,
            status: disposal.status,
            reason: link.reason || 'Hồ sơ Đã thanh lý không liên kết được tài sản chuẩn',
            candidateEquipmentId: asset?._id,
          });
        } else if (asset.status !== 'Thanh lý') {
          terminalDisposalBlockers.push({
            recordId: disposal._id,
            equipmentCode: disposal.equipmentCode,
            department: disposal.department,
            status: disposal.status,
            reason: `Hồ sơ Đã thanh lý nhưng tài sản đang ở trạng thái ${asset.status || '(trống)'}`,
            candidateEquipmentId: asset._id,
          });
        }
      }
      if (toId(disposal.activeEquipmentId)) {
        terminalDisposalBlockers.push({
          recordId: disposal._id,
          equipmentCode: disposal.equipmentCode,
          department: disposal.department,
          status: disposal.status,
          reason: 'Hồ sơ terminal vẫn còn activeEquipmentId và sẽ chiếm khóa unique của tài sản',
        });
      }
    }
  }
  const duplicateActiveDisposalsByRecords = new Map();
  for (const [identity, group] of [
    ...disposalCanonicalIdentity.entries(),
    ...disposalActiveIdentity.entries(),
  ]) {
    if (group.length < 2) continue;
    const recordSet = group.map((item) => toId(item._id)).sort().join('|');
    if (!duplicateActiveDisposalsByRecords.has(recordSet)) {
      duplicateActiveDisposalsByRecords.set(recordSet, { identity, group });
    }
  }
  const duplicateActiveDisposals = [...duplicateActiveDisposalsByRecords.values()];
  addCheck(checks, {
    id: 'ACTIVE_DISPOSAL_DATA_BLOCKER', severity: 'BLOCKER', issues: disposalBlockers,
    message: 'Hồ sơ thanh lý active phải có liên kết và khóa active hợp lệ.',
    recommendedAction: 'Dừng phê duyệt/thanh lý các hồ sơ này và xử lý migration trước.',
    sampleLimit, mapSample: linkSample,
  });
  addCheck(checks, {
    id: 'TERMINAL_DISPOSAL_DATA_BLOCKER', severity: 'BLOCKER', issues: terminalDisposalBlockers,
    message: 'Hồ sơ Đã thanh lý phải khớp tài sản đã Thanh lý; mọi hồ sơ terminal phải nhả activeEquipmentId.',
    recommendedAction: 'Đối chiếu hồ sơ giấy, sửa trạng thái/liên kết và dọn activeEquipmentId trước khi tạo unique index hoặc go-live.',
    sampleLimit, mapSample: linkSample,
  });
  addCheck(checks, {
    id: 'DUPLICATE_ACTIVE_DISPOSAL', severity: 'BLOCKER', issues: duplicateActiveDisposals,
    message: 'Một tài sản không được có nhiều hồ sơ thanh lý active.',
    recommendedAction: 'Chọn hồ sơ hợp lệ, đóng hồ sơ trùng rồi mới tạo unique index.',
    sampleLimit,
    mapSample: ({ identity, group }) => ({ identity, disposalIds: group.map((item) => toId(item._id)), statuses: group.map((item) => item.status) }),
  });
  addCheck(checks, {
    id: 'DISPOSAL_MIGRATION_WARNING', severity: 'WARNING', issues: disposalWarnings,
    message: 'Một số hồ sơ thanh lý cần canonicalize hoặc dọn khóa active.',
    recommendedAction: 'Đưa các bản ghi này vào kế hoạch migration có kiểm soát.',
    sampleLimit, mapSample: linkSample,
  });

  const expectedWorkflowsByEquipment = new Map();
  const addExpectedWorkflow = (asset, workflow) => {
    if (!asset) return;
    const key = toId(asset._id);
    const entries = expectedWorkflowsByEquipment.get(key) || [];
    entries.push(workflow);
    expectedWorkflowsByEquipment.set(key, entries);
  };
  for (const repair of repairs) {
    if (isArchived(repair) || !ACTIVE_REPAIR_STATUSES.has(repair.status)) continue;
    const link = resolveEquipmentLink(repair, maps);
    if (link.kind === 'VALID') {
      addExpectedWorkflow(link.asset, { type: 'REPAIR', workflowId: toId(repair._id), recordId: toId(repair._id) });
    }
  }
  for (const plan of maintenancePlans) {
    if (isArchived(plan) || !RESERVED_MAINTENANCE_STATUSES.has(plan.status)) continue;
    for (const item of plan.items || []) {
      if (CLOSED_MAINTENANCE_ITEMS.includes(item.status)) continue;
      const link = resolveEquipmentLink({ ...item, department: item.department || plan.department }, maps);
      if (link.kind === 'VALID') {
        addExpectedWorkflow(link.asset, {
          type: 'MAINTENANCE',
          workflowId: toId(plan._id),
          itemId: toId(item._id),
          recordId: toId(plan._id),
        });
      }
    }
  }
  for (const disposal of activeDisposals) {
    const link = resolveEquipmentLink(disposal, maps);
    const activeAsset = maps.byId.get(toId(disposal.activeEquipmentId));
    const reservationAsset = activeAsset || (link.kind === 'VALID' ? link.asset : undefined);
    if (reservationAsset) {
      addExpectedWorkflow(reservationAsset, { type: 'DISPOSAL', workflowId: toId(disposal._id), recordId: toId(disposal._id) });
    }
  }

  const workflowReservationBlockers = [];
  for (const asset of equipment) {
    const expected = expectedWorkflowsByEquipment.get(toId(asset._id)) || [];
    const reservation = asset.workflowReservation;
    if (expected.length > 1) {
      workflowReservationBlockers.push({
        equipmentId: toId(asset._id),
        equipmentCode: asset.code,
        reason: `Tài sản có ${expected.length} workflow active cùng lúc`,
        workflows: expected.map((entry) => `${entry.type}:${entry.recordId}`),
      });
      continue;
    }
    if (expected.length === 0) {
      if (reservation?.workflowId) {
        workflowReservationBlockers.push({
          equipmentId: toId(asset._id),
          equipmentCode: asset.code,
          reason: 'Tài sản còn reservation nhưng không có workflow active tương ứng',
        });
      }
      continue;
    }
    const [workflow] = expected;
    const matches = reservation?.type === workflow.type
      && toId(reservation.workflowId) === workflow.workflowId
      && (workflow.type !== 'MAINTENANCE' || toId(reservation.itemId) === workflow.itemId);
    if (!matches) {
      workflowReservationBlockers.push({
        equipmentId: toId(asset._id),
        equipmentCode: asset.code,
        reason: reservation?.workflowId
          ? 'Reservation không khớp workflow active'
          : 'Workflow active chưa có reservation trên tài sản',
        workflows: [`${workflow.type}:${workflow.recordId}`],
      });
    }
  }
  addCheck(checks, {
    id: 'EQUIPMENT_WORKFLOW_RESERVATION_BLOCKER',
    severity: 'BLOCKER',
    issues: workflowReservationBlockers,
    message: 'Mỗi tài sản chỉ được có đúng một workflow active và reservation phải khớp workflow đó.',
    recommendedAction: 'Dừng writer; đóng hồ sơ trùng/orphan hoặc backfill reservation theo hồ sơ đã duyệt trước khi go-live.',
    sampleLimit,
    mapSample: (item) => item,
  });

  const repairingRepairsByEquipment = new Map();
  const repairStatusBlockers = [];
  for (const repair of repairs) {
    if (isArchived(repair) || repair.status !== REPAIRING_STATUS) continue;
    const link = resolveEquipmentLink(repair, maps);
    if (link.kind !== 'VALID') {
      repairStatusBlockers.push({
        repairId: toId(repair._id),
        reqCode: repair.reqCode,
        equipmentCode: repair.equipmentCode,
        reason: 'Phiếu đang sửa chữa không liên kết được tài sản chuẩn',
      });
      continue;
    }
    const equipmentId = toId(link.asset._id);
    const entries = repairingRepairsByEquipment.get(equipmentId) || [];
    entries.push(repair);
    repairingRepairsByEquipment.set(equipmentId, entries);
  }
  for (const asset of equipment) {
    const equipmentId = toId(asset._id);
    const linkedRepairs = repairingRepairsByEquipment.get(equipmentId) || [];
    if (asset.status !== REPAIRING_STATUS && linkedRepairs.length === 0) continue;
    if (linkedRepairs.length !== 1) {
      repairStatusBlockers.push({
        equipmentId,
        equipmentCode: asset.code,
        equipmentStatus: asset.status,
        repairingRepairIds: linkedRepairs.map((repair) => toId(repair._id)),
        reason: asset.status === REPAIRING_STATUS
          ? `Tài sản Đang sửa chữa nhưng có ${linkedRepairs.length} phiếu Đang sửa chữa`
          : `Tài sản có ${linkedRepairs.length} phiếu Đang sửa chữa nhưng trạng thái là ${asset.status || '(trống)'}`,
      });
      continue;
    }
    const [repair] = linkedRepairs;
    if (asset.status !== REPAIRING_STATUS) {
      repairStatusBlockers.push({
        equipmentId,
        equipmentCode: asset.code,
        equipmentStatus: asset.status,
        repairId: toId(repair._id),
        reason: 'Phiếu Đang sửa chữa nhưng tài sản không ở trạng thái Đang sửa chữa',
      });
      continue;
    }
    const reservation = asset.workflowReservation;
    const reservationMatchesRepair = reservation?.type === 'REPAIR'
      && toId(reservation.workflowId) === toId(repair._id);
    if (!reservationMatchesRepair) {
      repairStatusBlockers.push({
        equipmentId,
        equipmentCode: asset.code,
        equipmentStatus: asset.status,
        repairId: toId(repair._id),
        reason: 'Tài sản và phiếu Đang sửa chữa không có reservation REPAIR khớp nhau',
      });
    }
  }
  addCheck(checks, {
    id: 'EQUIPMENT_REPAIR_STATUS_MISMATCH',
    severity: 'BLOCKER',
    issues: repairStatusBlockers,
    message: 'Trạng thái Đang sửa chữa của tài sản và phiếu sửa chữa phải khớp hai chiều với đúng reservation.',
    recommendedAction: 'Dừng writer; đối chiếu hồ sơ, sửa trạng thái mồ côi hoặc backfill reservation trước khi go-live.',
    sampleLimit,
    mapSample: (item) => item,
  });

  const missingContracts = procurements.filter((item) => (
    !isArchived(item) && REVIEWED_PROCUREMENT_STATUSES.includes(item.status)
    && (item.status !== 'TGĐ phê duyệt' || item.commercialSubmittedAt)
    && missingProcurementContract(item)
  ));
  addCheck(checks, {
    id: 'REVIEWED_PROCUREMENT_MISSING_CONTRACT', severity: 'BLOCKER', issues: missingContracts,
    message: 'Phiếu có dự toán hoặc tổng báo giá đã chọn từ 20.000.000 đồng cần số và tệp hợp đồng khi trình hoặc triển khai.',
    recommendedAction: 'HCTH đối chiếu hợp đồng gốc và bổ sung chứng từ cho từng phiếu thiếu.',
    sampleLimit,
    mapSample: (item) => ({ procurementId: toId(item._id), status: item.status }),
  });

  const unsignedContracts = procurements.filter((item) => !isArchived(item)
    && ['Đang thực hiện', 'Hoàn tất', 'Đã nhập kho'].includes(item.status) && requiresProcurementContract(item)
    && !(item.contractApprovedAt && item.contractApprovedBy));
  addCheck(checks, {
    id: 'EXECUTED_PROCUREMENT_MISSING_CONTRACT_APPROVAL', severity: 'WARNING', issues: unsignedContracts,
    message: 'Hồ sơ đã thực hiện chưa ghi nhận riêng việc Tổng giám đốc duyệt hợp đồng.',
    recommendedAction: 'Đối chiếu hợp đồng giấy. Hồ sơ đang xử lý cần trình duyệt trước bước tiếp theo.',
    sampleLimit, mapSample: (item) => ({ procurementId: toId(item._id), status: item.status }),
  });

  const rejectedMissingReason = rejectedProcurements.filter((item) => !hasText(item.rejectionReason));
  const rejectedMissingTrace = rejectedProcurements.filter((item) => !hasText(item.rejectedBy) || !safeDate(item.rejectedDate));
  addCheck(checks, {
    id: 'REJECTED_PROCUREMENT_MISSING_REASON', severity: 'BLOCKER', issues: rejectedMissingReason,
    message: 'Phiếu mua sắm bị từ chối phải có lý do để đơn vị điều chỉnh.',
    recommendedAction: 'Bổ sung lý do từ hồ sơ giấy/audit log; không tự suy diễn nội dung.',
    sampleLimit,
    mapSample: (item) => ({ procurementId: toId(item._id), title: item.title, department: item.department }),
  });
  addCheck(checks, {
    id: 'REJECTED_PROCUREMENT_MISSING_TRACE', severity: 'WARNING', issues: rejectedMissingTrace,
    message: 'Phiếu bị từ chối nên có người và ngày từ chối để truy vết.',
    recommendedAction: 'Đối chiếu AuditLog hoặc hồ sơ giấy trước khi backfill.',
    sampleLimit,
    mapSample: (item) => ({ procurementId: toId(item._id), hasRejectedBy: hasText(item.rejectedBy), hasRejectedDate: Boolean(safeDate(item.rejectedDate)) }),
  });

  const rejectedRepairs = repairs.filter((item) => item.status === 'Từ chối');
  const rejectedRepairMissingReason = rejectedRepairs.filter((item) => !hasText(item.rejectionReason));
  const rejectedRepairMissingTrace = rejectedRepairs.filter((item) => !hasText(item.rejectedBy) || !safeDate(item.rejectedDate));
  addCheck(checks, {
    id: 'REJECTED_REPAIR_MISSING_REASON', severity: 'BLOCKER', issues: rejectedRepairMissingReason,
    message: 'Phiếu sửa chữa bị từ chối phải có lý do để đơn vị bổ sung.',
    recommendedAction: 'Bổ sung lý do từ hồ sơ giấy/audit log; không tự suy diễn nội dung.',
    sampleLimit,
    mapSample: (item) => ({ repairId: toId(item._id), reqCode: item.reqCode, department: item.department }),
  });
  addCheck(checks, {
    id: 'REJECTED_REPAIR_MISSING_TRACE', severity: 'WARNING', issues: rejectedRepairMissingTrace,
    message: 'Phiếu sửa chữa bị từ chối nên có người và ngày từ chối để truy vết.',
    recommendedAction: 'Đối chiếu AuditLog hoặc hồ sơ giấy trước khi backfill.',
    sampleLimit,
    mapSample: (item) => ({ repairId: toId(item._id), hasRejectedBy: hasText(item.rejectedBy), hasRejectedDate: Boolean(safeDate(item.rejectedDate)) }),
  });

  const rejectedDisposals = disposals.filter((item) => item.status === 'Từ chối');
  const rejectedDisposalMissingReason = rejectedDisposals.filter((item) => !hasText(item.rejectionReason));
  const rejectedDisposalMissingTrace = rejectedDisposals.filter((item) => !hasText(item.rejectedBy) || !safeDate(item.rejectedDate));
  addCheck(checks, {
    id: 'REJECTED_DISPOSAL_MISSING_REASON', severity: 'BLOCKER', issues: rejectedDisposalMissingReason,
    message: 'Hồ sơ thanh lý bị từ chối phải có lý do để HCTH hoàn thiện.',
    recommendedAction: 'Bổ sung lý do từ hồ sơ giấy/audit log; không tự suy diễn nội dung.',
    sampleLimit,
    mapSample: (item) => ({ disposalId: toId(item._id), equipmentCode: item.equipmentCode, department: item.department }),
  });
  addCheck(checks, {
    id: 'REJECTED_DISPOSAL_MISSING_TRACE', severity: 'WARNING', issues: rejectedDisposalMissingTrace,
    message: 'Hồ sơ thanh lý bị từ chối nên có người và ngày từ chối để truy vết.',
    recommendedAction: 'Đối chiếu AuditLog hoặc hồ sơ giấy trước khi backfill.',
    sampleLimit,
    mapSample: (item) => ({ disposalId: toId(item._id), hasRejectedBy: hasText(item.rejectedBy), hasRejectedDate: Boolean(safeDate(item.rejectedDate)) }),
  });

  const duplicateRepairCodes = groupDuplicates(repairs, (repair) => normalize(repair.reqCode));
  const duplicateNoticeYears = groupDuplicates(procurementNotices, (notice) => String(notice.targetYear || ''));
  const equipmentWithProcurementSource = equipment.filter((asset) => asset.procurementSource?.requestId);
  const duplicateProcurementSources = groupDuplicates(equipmentWithProcurementSource, (asset) => {
    const source = asset.procurementSource;
    return `${toId(source.requestId)}|${toId(source.itemId)}|${String(source.unitIndex ?? '')}`;
  });
  addCheck(checks, {
    id: 'DUPLICATE_REPAIR_CODE', severity: 'BLOCKER', issues: duplicateRepairCodes,
    message: 'Mã phiếu sửa chữa phải duy nhất.',
    recommendedAction: 'Giải quyết mã phiếu trùng trước khi tạo/kiểm tra unique index.',
    sampleLimit,
    mapSample: ({ key, group }) => ({ normalizedReqCode: key, repairIds: group.map((item) => toId(item._id)) }),
  });
  addCheck(checks, {
    id: 'DUPLICATE_PROCUREMENT_NOTICE_YEAR', severity: 'BLOCKER', issues: duplicateNoticeYears,
    message: 'Mỗi năm chỉ có một thông báo nhu cầu mua sắm.',
    recommendedAction: 'Hợp nhất thông báo trùng năm trước khi tạo unique index.',
    sampleLimit,
    mapSample: ({ key, group }) => ({ targetYear: key, noticeIds: group.map((item) => toId(item._id)) }),
  });
  addCheck(checks, {
    id: 'DUPLICATE_PROCUREMENT_IMPORT_SOURCE', severity: 'BLOCKER', issues: duplicateProcurementSources,
    message: 'Một đơn vị tài sản nhập kho không được sinh lặp từ cùng nguồn mua sắm.',
    recommendedAction: 'Đối chiếu biên bản nhập kho và xử lý bản ghi trùng trước khi tạo index.',
    sampleLimit,
    mapSample: ({ key, group }) => ({ sourceTuple: key, equipmentIds: group.map((item) => toId(item._id)) }),
  });

  addCheck(checks, {
    id: 'INDEX_AUDIT_UNAVAILABLE', severity: 'BLOCKER', issues: [...indexReadErrors],
    message: 'Không thể đọc metadata index của một số collection nên chưa thể xác nhận hàng rào dữ liệu.',
    recommendedAction: 'Cấp quyền đọc metadata index cho tài khoản audit và chạy lại; không tự sync index.',
    sampleLimit,
    mapSample: (collection) => ({ collection }),
  });
  const missingRuntimeCollections = [AUDIT_COLLECTIONS.auditOutboxes]
    .filter((collection) => !collectionsPresent.has(collection));
  addCheck(checks, {
    id: 'MISSING_REQUIRED_RUNTIME_COLLECTION',
    severity: 'BLOCKER',
    issues: missingRuntimeCollections,
    message: 'Collection hạ tầng bắt buộc phải được tạo trước khi mở backend ghi.',
    recommendedAction: 'Chạy release migration có kiểm soát sau backup; không bật autoCreate trong production.',
    sampleLimit,
    mapSample: (collection) => ({ collection }),
  });
  addCheck(checks, {
    id: 'PENDING_TRANSACTIONAL_AUDIT_OUTBOX',
    severity: 'BLOCKER',
    issues: auditOutboxPendingCount > 0 ? [{ count: auditOutboxPendingCount }] : [],
    message: 'Transactional audit outbox phải được đồng bộ hết trước khi mở hệ thống.',
    recommendedAction: 'Giữ writer đóng băng, chạy outbox drain/replay và xác minh AuditLog trước khi go-live.',
    sampleLimit,
    mapSample: ({ count }) => ({ pendingCount: count }),
  });
  const missingIndexes = EXPECTED_UNIQUE_INDEXES.filter((expected) => (
    !indexReadErrors.has(expected.collection)
    && !(indexes[expected.collection] || []).some((index) => indexMatches(index, expected))
  ));
  addCheck(checks, {
    id: 'MISSING_REQUIRED_UNIQUE_INDEX', severity: 'BLOCKER', issues: missingIndexes,
    message: 'Các unique index bảo vệ định danh và tính idempotent phải tồn tại đúng key/options.',
    recommendedAction: 'Chỉ tạo index sau khi các kiểm tra dữ liệu trùng đã sạch và đã có backup.',
    sampleLimit,
    mapSample: (expected) => ({ collection: expected.collection, index: expected.options.name, key: expected.key }),
  });

  const requiredCollections = Object.values(AUDIT_COLLECTIONS);
  const missingCollections = requiredCollections.filter((name) => !collectionsPresent.has(name));
  addCheck(checks, {
    id: 'MISSING_EXPECTED_COLLECTION', severity: 'WARNING', issues: missingCollections,
    message: 'Một số collection dự kiến chưa tồn tại hoặc tài khoản audit không có quyền nhìn thấy.',
    recommendedAction: 'Xác nhận database đích, quyền read và lịch sử sử dụng module tương ứng.',
    sampleLimit,
    mapSample: (collection) => ({ collection }),
  });

  const snapshotIssue = snapshot.consistentSnapshot === true
    ? []
    : [{ topologyType: snapshot.topologyType || 'Unknown' }];
  addCheck(checks, {
    id: 'CONSISTENT_READ_SNAPSHOT', severity: 'BLOCKER', issues: snapshotIssue,
    message: 'Dữ liệu nhiều collection phải được đọc trong cùng một snapshot nhất quán.',
    recommendedAction: 'Chạy audit trên Atlas/replica set có primary; nếu buộc dùng standalone, dừng toàn bộ thao tác ghi rồi chạy lại và vẫn xem kết quả là chưa đủ điều kiện migration tự động.',
    sampleLimit,
  });

  const topologyIssue = TRANSACTION_TOPOLOGIES.has(snapshot.topologyType)
    ? []
    : [{ topologyType: snapshot.topologyType || 'Unknown' }];
  addCheck(checks, {
    id: 'TRANSACTION_CAPABLE_TOPOLOGY', severity: 'BLOCKER', issues: topologyIssue,
    message: 'Production cần Atlas/replica set/sharded topology để bảo đảm transaction nhiều collection.',
    recommendedAction: 'Không triển khai production trên MongoDB standalone.',
    sampleLimit,
  });

  const summary = {
    blockers: checks.filter((check) => check.status === 'FAIL' && check.severity === 'BLOCKER').length,
    warnings: checks.filter((check) => check.status === 'FAIL' && check.severity === 'WARNING').length,
    passed: checks.filter((check) => check.status === 'PASS').length,
    affectedRecords: checks.reduce((sum, check) => sum + check.count, 0),
  };

  return {
    meta: {
      mode: 'READ_ONLY_DRY_RUN',
      generatedAt: now.toISOString(),
      databaseName: snapshot.databaseName,
      topologyType: snapshot.topologyType || 'Unknown',
      transactionsSupported: TRANSACTION_TOPOLOGIES.has(snapshot.topologyType),
      consistentSnapshot: snapshot.consistentSnapshot === true,
      sampleLimit,
      activeDisposalCount: activeDisposals.length,
    },
    summary,
    checks,
  };
}

export function formatHumanAuditReport(report, { includePassed = false } = {}) {
  const lines = [
    'ASSET MANAGEMENT DATA AUDIT — READ ONLY',
    `Database: ${report.meta.databaseName}`,
    `Generated: ${report.meta.generatedAt}`,
    `Topology: ${report.meta.topologyType} (transactions: ${report.meta.transactionsSupported ? 'yes' : 'no'})`,
    `Consistent data snapshot: ${report.meta.consistentSnapshot ? 'yes' : 'no'}`,
    `Summary: ${report.summary.blockers} blocker checks, ${report.summary.warnings} warning checks, ${report.summary.passed} passed`,
    '',
  ];
  const checks = includePassed ? report.checks : report.checks.filter((check) => check.status === 'FAIL');
  if (checks.length === 0) lines.push('Không phát hiện blocker hoặc warning trong phạm vi audit.');
  for (const check of checks) {
    lines.push(`[${check.severity}] ${check.status} ${check.id} (${check.count})`);
    lines.push(`  ${check.message}`);
    if (check.recommendedAction) lines.push(`  Khuyến nghị: ${check.recommendedAction}`);
    for (const sample of check.samples) lines.push(`  Mẫu: ${JSON.stringify(sample)}`);
  }
  lines.push('', 'Công cụ này không thay đổi dữ liệu và không tự chạy migration/index sync.');
  return lines.join('\n');
}

export function formatSafeAuditFailure(error) {
  const name = hasText(error?.name) ? error.name : 'Error';
  const code = error?.code == null ? 'N/A' : String(error.code);
  return `Audit thất bại (${name}, code ${code}). Kiểm tra URI, tên database và quyền read; chi tiết kết nối đã được ẩn.`;
}
