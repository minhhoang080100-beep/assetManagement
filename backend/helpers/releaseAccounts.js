import crypto from 'node:crypto';
import { isBcryptSafePassword } from './passwordPolicy.js';
import fs from 'node:fs/promises';
import path from 'node:path';

export const RELEASE_ACCOUNT_MIGRATION_ID = '2026-11-23-account-rotation-v1';
export const RELEASE_SYSTEM_ADMIN_USERNAME = 'system_admin';
export const RELEASE_HCTH_USERNAME = 'admin_hcth';

const SYSTEM_ADMIN_PROFILE = Object.freeze({
  username: RELEASE_SYSTEM_ADMIN_USERNAME,
  fullName: 'Quản trị hệ thống',
  role: 'ADMIN',
  department: 'Quản trị hệ thống',
  isActive: true,
});

const HCTH_PROFILE = Object.freeze({
  username: RELEASE_HCTH_USERNAME,
  fullName: 'Tài khoản Phòng Hành chính tổng hợp',
  role: 'HCTH',
  department: 'Văn phòng Cảng - Phòng Hành chính tổng hợp',
  isActive: true,
});

export function normalizeReleaseUsername(value) {
  return String(value || '').trim().toLocaleLowerCase('vi');
}

export function releaseAccountConfirmation(databaseName) {
  return `APPLY_ACCOUNTS:${databaseName}:${RELEASE_ACCOUNT_MIGRATION_ID}`;
}

export function generateTemporaryPassword(randomBytes = crypto.randomBytes) {
  // The fixed prefix guarantees every generated value contains upper/lower
  // case, a digit and a special character. Random material supplies entropy.
  return `T!1a${randomBytes(18).toString('base64url')}`;
}

function normalizedPasswordVersion(value) {
  return Number.isInteger(value) && value >= 0 ? value : 0;
}

function sourceUserShape(user) {
  return {
    id: String(user?._id || ''),
    username: String(user?.username || ''),
    role: String(user?.role || ''),
    department: String(user?.department || ''),
    isActive: user?.isActive !== false,
    passwordVersion: Number.isInteger(user?.passwordVersion) ? user.passwordVersion : null,
    updatedAt: user?.updatedAt ? new Date(user.updatedAt).toISOString() : null,
  };
}

export function releaseAccountSourceFingerprint(users) {
  const source = users
    .map(sourceUserShape)
    .sort((left, right) => `${left.id}:${left.username}`.localeCompare(`${right.id}:${right.username}`));
  return crypto.createHash('sha256').update(JSON.stringify(source)).digest('hex');
}

export function inspectReleaseAccountState(users) {
  if (!Array.isArray(users) || users.length === 0) {
    throw new Error('Database không có tài khoản hiện hữu; từ chối migration tự động.');
  }
  if (users.length > 1000) {
    throw new Error('Số tài khoản vượt giới hạn migration an toàn (1000).');
  }

  const normalizedGroups = new Map();
  for (const user of users) {
    const username = normalizeReleaseUsername(user?.username);
    if (!username) throw new Error('Có tài khoản thiếu username; dừng migration.');
    const group = normalizedGroups.get(username) || [];
    group.push(user);
    normalizedGroups.set(username, group);
  }
  const duplicateUsernames = [...normalizedGroups.entries()]
    .filter(([, group]) => group.length > 1)
    .map(([username, group]) => ({ username, count: group.length }));
  if (duplicateUsernames.length > 0) {
    throw new Error(`Username trùng sau chuẩn hóa: ${duplicateUsernames.map((item) => item.username).join(', ')}.`);
  }

  const systemAdmin = normalizedGroups.get(RELEASE_SYSTEM_ADMIN_USERNAME)?.[0];
  const hcth = normalizedGroups.get(RELEASE_HCTH_USERNAME)?.[0];
  return {
    accountCount: users.length,
    sourceFingerprint: releaseAccountSourceFingerprint(users),
    systemAdminPresent: Boolean(systemAdmin),
    systemAdminReady: Boolean(systemAdmin && systemAdmin.role === 'ADMIN' && systemAdmin.isActive !== false),
    hcthPresent: Boolean(hcth),
    hcthReady: Boolean(hcth && hcth.role === 'HCTH' && hcth.isActive !== false),
    invalidPasswordVersionCount: users.filter(
      (user) => !Number.isInteger(user.passwordVersion) || user.passwordVersion < 0,
    ).length,
    pendingPasswordChangeCount: users.filter(
      (user) => user.isActive !== false && user.mustChangePassword !== false,
    ).length,
  };
}

function nextUniquePassword(usedPasswords, passwordGenerator) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const password = passwordGenerator();
    if (typeof password !== 'string' || password.length < 12
      || !isBcryptSafePassword(password)
      || !/[A-Za-zÀ-ỹ]/u.test(password)
      || !/\d/.test(password)
      || !/[^\p{L}\p{N}\s]/u.test(password)) {
      throw new Error('Bộ sinh mật khẩu tạm không đáp ứng chính sách.');
    }
    if (!usedPasswords.has(password)) {
      usedPasswords.add(password);
      return password;
    }
  }
  throw new Error('Không thể sinh mật khẩu tạm duy nhất.');
}

export function buildReleaseAccountPlan(users, {
  passwordGenerator = () => generateTemporaryPassword(),
} = {}) {
  const state = inspectReleaseAccountState(users);
  const usedPasswords = new Set();
  const accounts = users.map((user) => ({
    existing: true,
    id: user._id,
    username: normalizeReleaseUsername(user.username),
    fullName: user.fullName,
    role: user.role,
    department: user.department,
    isActive: user.isActive !== false,
    nextPasswordVersion: normalizedPasswordVersion(user.passwordVersion) + 1,
  }));

  let systemAdmin = accounts.find(
    (account) => normalizeReleaseUsername(account.username) === RELEASE_SYSTEM_ADMIN_USERNAME,
  );
  if (!systemAdmin) {
    systemAdmin = {
      existing: false,
      ...SYSTEM_ADMIN_PROFILE,
      nextPasswordVersion: 1,
    };
    accounts.push(systemAdmin);
  } else {
    Object.assign(systemAdmin, SYSTEM_ADMIN_PROFILE);
  }

  let hcth = accounts.find(
    (account) => normalizeReleaseUsername(account.username) === RELEASE_HCTH_USERNAME,
  );
  if (!hcth) {
    hcth = {
      existing: false,
      ...HCTH_PROFILE,
      nextPasswordVersion: 1,
    };
    accounts.push(hcth);
  } else {
    Object.assign(hcth, HCTH_PROFILE);
  }

  for (const account of accounts) {
    account.temporaryPassword = nextUniquePassword(usedPasswords, passwordGenerator);
  }

  return {
    migrationId: RELEASE_ACCOUNT_MIGRATION_ID,
    sourceFingerprint: state.sourceFingerprint,
    existingAccountCount: users.length,
    finalAccountCount: accounts.length,
    createdUsernames: accounts.filter((account) => !account.existing).map((account) => account.username),
    roleChanges: accounts
      .filter((account) => {
        const source = users.find((user) => String(user._id) === String(account.id));
        return source && source.role !== account.role;
      })
      .map((account) => ({ username: account.username, role: account.role })),
    accounts,
  };
}

function pathIsInside(parentPath, candidatePath) {
  const relative = path.relative(path.resolve(parentPath), path.resolve(candidatePath));
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

export function validateReleaseManifestPath(outputPath, repositoryRoot) {
  if (!outputPath || !path.isAbsolute(outputPath)) {
    throw new Error('RELEASE_ACCOUNT_MANIFEST_PATH phải là đường dẫn tuyệt đối.');
  }
  const resolved = path.resolve(outputPath);
  if (path.extname(resolved).toLowerCase() !== '.json') {
    throw new Error('Manifest mật khẩu tạm phải dùng phần mở rộng .json.');
  }
  if (pathIsInside(repositoryRoot, resolved)) {
    throw new Error('Manifest mật khẩu tạm phải nằm ngoài repository.');
  }
  return resolved;
}

export async function writeReleaseManifestExclusive({ outputPath, repositoryRoot, manifest }) {
  const requested = validateReleaseManifestPath(outputPath, repositoryRoot);
  const directory = await fs.realpath(path.dirname(requested)).catch(() => null);
  if (!directory || !(await fs.stat(directory)).isDirectory()) {
    throw new Error('Thư mục chứa manifest chưa tồn tại; không tự tạo thư mục bí mật.');
  }
  const resolved = validateReleaseManifestPath(path.join(directory, path.basename(requested)), await fs.realpath(repositoryRoot));

  const contents = `${JSON.stringify(manifest, null, 2)}\n`;
  let handle;
  let created = false;
  try {
    handle = await fs.open(resolved, 'wx', 0o600);
    created = true;
    await handle.writeFile(contents, { encoding: 'utf8' });
    await handle.sync();
    await handle?.close().catch(() => undefined);
    handle = undefined;
    await fs.chmod(resolved, 0o600);
    const verified = await fs.readFile(resolved, 'utf8');
    if (verified !== contents) {
      throw new Error('Không xác minh được nội dung manifest sau khi ghi; không được migration.');
    }
  } catch (error) {
    await handle?.close().catch(() => undefined);
    if (created) await fs.unlink(resolved).catch(() => undefined);
    throw error;
  }
  return {
    outputPath: resolved,
    sha256: crypto.createHash('sha256').update(contents).digest('hex'),
    byteLength: Buffer.byteLength(contents),
  };
}

export function buildReleaseManifest(plan, generatedAt = new Date()) {
  return {
    version: 1,
    migrationId: RELEASE_ACCOUNT_MIGRATION_ID,
    generatedAt: generatedAt.toISOString(),
    warning: 'TỐI MẬT - phân phối riêng từng dòng; xóa an toàn sau khi mọi người đã đổi mật khẩu.',
    accounts: plan.accounts.map((account) => ({
      username: account.username,
      temporaryPassword: account.temporaryPassword,
      role: account.role,
      department: account.department,
      isActive: account.isActive,
      createdByMigration: !account.existing,
    })),
  };
}

export const releaseAccountProfiles = {
  systemAdmin: SYSTEM_ADMIN_PROFILE,
  hcth: HCTH_PROFILE,
};
