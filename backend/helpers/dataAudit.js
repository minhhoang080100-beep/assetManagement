export const APPLICATION_DATABASE_AUDIT_CONFIRMATION = 'READ_ONLY_ONLY';

export const AUDIT_COLLECTIONS = Object.freeze({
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

export const EXPECTED_UNIQUE_INDEXES = Object.freeze([
  { collection: 'users', key: { username: 1 }, unique: true, label: 'users.username' },
  { collection: 'equipment', key: { code: 1 }, unique: true, label: 'equipment.code' },
  { collection: 'repairrequests', key: { reqCode: 1 }, unique: true, label: 'repairrequests.reqCode' },
  { collection: 'procurementnotices', key: { targetYear: 1 }, unique: true, label: 'procurementnotices.targetYear' },
  {
    collection: 'disposalrequests',
    key: { activeEquipmentId: 1 },
    unique: true,
    sparse: true,
    name: 'unique_active_disposal_per_equipment',
    label: 'disposalrequests.activeEquipmentId',
  },
  {
    collection: 'equipment',
    key: {
      'procurementSource.requestId': 1,
      'procurementSource.itemId': 1,
      'procurementSource.unitIndex': 1,
    },
    unique: true,
    partialFilterExpression: { 'procurementSource.requestId': { $exists: true } },
    name: 'unique_procurement_import_unit',
    label: 'equipment.procurementSource',
  },
]);

const ALLOWED_ROLES = new Set(['ADMIN', 'HCTH', 'MANAGER', 'USER', 'DIRECTOR', 'DEPUTY_DIRECTOR']);
const ALLOWED_SCOPES = new Set(['PROCUREMENT', 'REPAIR', 'MAINTENANCE', 'DISPOSAL']);
const ACTIVE_REPAIR_STATUSES = new Set(['Chờ duyệt', 'Đã tiếp nhận', 'TGĐ phê duyệt', 'Đang sửa chữa']);
const ACTIVE_MAINTENANCE_STATUSES = new Set(['Đang lập', 'Chờ duyệt', 'TGĐ phê duyệt']);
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

function keysEqual(actual = {}, expected = {}) {
  const actualEntries = Object.entries(actual);
  const expectedEntries = Object.entries(expected);
  return actualEntries.length === expectedEntries.length
    && actualEntries.every(([key, direction], index) => (
      key === expectedEntries[index][0] && direction === expectedEntries[index][1]
    ));
}

function objectsEqual(actual, expected) {
  return JSON.stringify(actual ?? null) === JSON.stringify(expected ?? null);
}

function matchesExpectedIndex(index, expected) {
  if (!keysEqual(index?.key, expected.key)) return false;
  if (expected.unique === true && index.unique !== true) return false;
  if (expected.sparse === true && index.sparse !== true) return false;
  if (expected.name && index.name !== expected.name) return false;
  if (expected.partialFilterExpression
    && !objectsEqual(index.partialFilterExpression, expected.partialFilterExpression)) return false;
  return true;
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

function equipmentMaps(equipment) {
  const byId = new Map();
  const byCode = new Map();
  for (const asset of equipment) {
    byId.set(toId(asset._id), asset);
    const code = normalize(asset.code);
    if (!code) continue;
    const matches = byCode.get(code) || [];
    matches.push(asset);
    byCode.set(code, matches);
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
    if (equipmentCode && normalize(asset.code) !== equipmentCode) mismatches.push('equipmentCode');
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
  const rejectedProcurements = snapshot.rejectedProcurements || [];
  const procurementNotices = snapshot.procurementNotices || [];
  const collectionsPresent = new Set(snapshot.collectionsPresent || []);
  const indexes = snapshot.indexes || {};
  const indexReadErrors = new Set(snapshot.indexReadErrors || []);
  const checks = [];
  const maps = equipmentMaps(equipment);

  const activeAdmins = users.filter((user) => isActiveUser(user) && user.role === 'ADMIN');
  addCheck(checks, {
    id: 'ACTIVE_SYSTEM_ADMIN',
    severity: 'BLOCKER',
    issues: activeAdmins.length > 0 ? [] : [{ reason: 'Không có ADMIN hoạt động' }],
    message: 'Database phải có ít nhất một tài khoản ADMIN hệ thống đang hoạt động.',
    recommendedAction: 'Tạo và kiểm thử một ADMIN hệ thống riêng trước khi đổi tài khoản nghiệp vụ sang HCTH.',
    sampleLimit,
  });

  const activeHcth = users.filter((user) => isActiveUser(user) && user.role === 'HCTH');
  addCheck(checks, {
    id: 'ACTIVE_HCTH',
    severity: 'BLOCKER',
    issues: activeHcth.length > 0 ? [] : [{ reason: 'Không có HCTH hoạt động' }],
    message: 'Database phải có ít nhất một tài khoản HCTH đang hoạt động.',
    recommendedAction: 'Chuyển tài khoản nghiệp vụ HCTH sang role HCTH sau khi đã có ADMIN hệ thống riêng.',
    sampleLimit,
  });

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
    const scopes = Array.isArray(delegation.scopes) ? delegation.scopes : [];
    const invalidReasons = [];
    if (!hasText(delegation.reference)) invalidReasons.push('thiếu số/văn bản ủy quyền');
    if (!validFrom) invalidReasons.push('validFrom không hợp lệ');
    if (!validUntil) invalidReasons.push('validUntil không hợp lệ');
    if (validFrom && validUntil && validFrom > validUntil) invalidReasons.push('validFrom sau validUntil');
    if (scopes.length === 0) invalidReasons.push('không có phạm vi');
    if (new Set(scopes).size !== scopes.length) invalidReasons.push('phạm vi bị lặp');
    if (scopes.some((scope) => !ALLOWED_SCOPES.has(scope))) invalidReasons.push('có phạm vi không hợp lệ');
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
    if (link.kind === 'AUTO_CANDIDATE') repairCandidates.push(issue);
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
        && item.status !== 'Đã thực hiện' && !isArchived(plan);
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
      if (link.kind === 'AUTO_CANDIDATE') maintenanceCandidates.push(issue);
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
      if (!toId(disposal.equipmentId)) {
        disposalWarnings.push({ recordId: disposal._id, equipmentCode: disposal.equipmentCode, status: disposal.status, reason: 'Thiếu equipmentId', candidateEquipmentId: asset?._id });
      }
      if (!activeEquipmentId) {
        disposalBlockers.push({ recordId: disposal._id, equipmentCode: disposal.equipmentCode, status: disposal.status, reason: 'Hồ sơ active thiếu activeEquipmentId', candidateEquipmentId: asset?._id });
      } else if (!activeAsset) {
        disposalBlockers.push({ recordId: disposal._id, equipmentCode: disposal.equipmentCode, status: disposal.status, reason: 'activeEquipmentId không tồn tại trong danh mục tài sản' });
      } else if (asset && activeEquipmentId !== toId(asset._id)) {
        disposalBlockers.push({ recordId: disposal._id, equipmentCode: disposal.equipmentCode, status: disposal.status, reason: 'activeEquipmentId không khớp tài sản chuẩn đã phân giải', candidateEquipmentId: asset._id });
      }
      if (!asset || ['BROKEN_ID', 'CONFLICT', 'ORPHAN', 'MISMATCH'].includes(link.kind)) {
        disposalBlockers.push({ recordId: disposal._id, equipmentCode: disposal.equipmentCode, department: disposal.department, status: disposal.status, reason: link.reason || 'Không liên kết được tài sản' });
      } else {
        if (isArchived(asset) || asset.status === 'Thanh lý') {
          disposalBlockers.push({ recordId: disposal._id, equipmentCode: disposal.equipmentCode, status: disposal.status, reason: 'Hồ sơ active trỏ tới tài sản đã thanh lý/lưu trữ' });
        }
        const canonicalMismatch = normalize(disposal.equipmentCode) !== normalize(asset.code)
          || normalize(disposal.equipmentName) !== normalize(asset.name)
          || normalize(disposal.department) !== normalize(asset.department);
        if (canonicalMismatch) {
          disposalWarnings.push({ recordId: disposal._id, equipmentCode: disposal.equipmentCode, status: disposal.status, reason: 'Tên/mã/đơn vị chưa khớp dữ liệu tài sản chuẩn', candidateEquipmentId: asset._id });
        }
      }
    } else if (toId(disposal.activeEquipmentId)) {
      disposalWarnings.push({ recordId: disposal._id, equipmentCode: disposal.equipmentCode, status: disposal.status, reason: 'Hồ sơ terminal vẫn còn activeEquipmentId' });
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
  const missingIndexes = EXPECTED_UNIQUE_INDEXES.filter((expected) => (
    !indexReadErrors.has(expected.collection)
    && !(indexes[expected.collection] || []).some((index) => matchesExpectedIndex(index, expected))
  ));
  addCheck(checks, {
    id: 'MISSING_REQUIRED_UNIQUE_INDEX', severity: 'BLOCKER', issues: missingIndexes,
    message: 'Các unique index bảo vệ định danh và tính idempotent phải tồn tại đúng key/options.',
    recommendedAction: 'Chỉ tạo index sau khi các kiểm tra dữ liệu trùng đã sạch và đã có backup.',
    sampleLimit,
    mapSample: (expected) => ({ collection: expected.collection, index: expected.name || expected.label, key: expected.key }),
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
