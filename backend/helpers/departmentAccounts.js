import bcrypt from 'bcrypt';
import User from '../models/User.js';
import { assertBcryptSafePassword } from './passwordPolicy.js';
import { DEPARTMENTS, DEPT_CODE_MAP, UNIT_CODE_MAP } from './departments.js';

const SALT_ROUNDS = 12;
const MIN_SEED_PASSWORD_LENGTH = 12;
export const SHARED_DEVELOPMENT_PASSWORD_CONFIRMATION = 'LOCAL_SEED_ONLY';

export const DEPRECATED_SEED_USERNAMES = ['ketoan_cl', 'kythuat_bt'];
export const DEFAULT_SYSTEM_ADMIN_USERNAME = 'system_admin';

export function assertDevelopmentSharedPasswordSeed(env = process.env) {
  if (String(env.NODE_ENV || '').toLowerCase() === 'production') {
    throw new Error('Không được tạo hàng loạt tài khoản bằng mật khẩu dùng chung trong production.');
  }
  if (env.ALLOW_SHARED_DEVELOPMENT_PASSWORDS !== SHARED_DEVELOPMENT_PASSWORD_CONFIRMATION) {
    throw new Error(
      `Chỉ seed tài khoản dùng chung trong môi trường dùng một lần khi ALLOW_SHARED_DEVELOPMENT_PASSWORDS=${SHARED_DEVELOPMENT_PASSWORD_CONFIRMATION}.`,
    );
  }
}

export const PERSONAL_APPROVER_ACCOUNTS = [
  {
    username: 'tgd',
    fullName: 'Tổng Giám đốc',
    role: 'DIRECTOR',
    department: 'Văn phòng Cảng - Phòng Tổng Giám đốc',
  },
  {
    username: 'ptgd',
    fullName: 'Phó Tổng Giám đốc Kinh doanh',
    role: 'DEPUTY_DIRECTOR',
    department: 'Văn phòng Cảng - Phòng Phó Tổng Giám đốc Kinh doanh',
  },
];

function toUsernamePart(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[^a-zA-Z0-9]+/g, '')
    .toLowerCase();
}

export function getDepartmentAccountUsername(unit, department) {
  if (unit === 'Văn phòng Cảng' && department === 'Phòng Hành chính tổng hợp') {
    return 'admin_hcth';
  }

  const unitCode = UNIT_CODE_MAP[unit] || unit;
  const deptCode = DEPT_CODE_MAP[department] || department;
  return `${toUsernamePart(unitCode)}_${toUsernamePart(deptCode)}`;
}

function getDepartmentAccountRole(unit, department) {
  if (unit === 'Văn phòng Cảng' && department === 'Phòng Hành chính tổng hợp') {
    return 'HCTH';
  }
  return 'USER';
}

export function buildSystemAdminAccount(passwordHash, {
  username = DEFAULT_SYSTEM_ADMIN_USERNAME,
  fullName = 'Quản trị hệ thống',
  department = 'Quản trị hệ thống',
} = {}) {
  return {
    username: String(username).trim().toLowerCase(),
    password: passwordHash,
    fullName,
    role: 'ADMIN',
    department,
    isActive: true,
    mustChangePassword: true,
    passwordVersion: 0,
    passwordChangedAt: new Date(),
  };
}

export function buildDepartmentAccounts(passwordHash) {
  const departmentAccounts = DEPARTMENTS.flatMap(({ group, items }) =>
    items.map((department) => {
      const fullDepartment = `${group} - ${department}`;
      return {
        username: getDepartmentAccountUsername(group, department),
        password: passwordHash,
        fullName: `Tài khoản ${fullDepartment}`,
        role: getDepartmentAccountRole(group, department),
        department: fullDepartment,
        isActive: true,
        mustChangePassword: true,
        passwordVersion: 0,
        passwordChangedAt: new Date(),
      };
    }),
  );

  const personalAccounts = PERSONAL_APPROVER_ACCOUNTS.map((account) => ({
    ...account,
    password: passwordHash,
    isActive: true,
    mustChangePassword: true,
    passwordVersion: 0,
    passwordChangedAt: new Date(),
  }));

  return [...departmentAccounts, ...personalAccounts];
}

export async function seedDepartmentAccounts(password, { pruneDeprecated = true } = {}) {
  assertDevelopmentSharedPasswordSeed();
  if (!password || password.length < MIN_SEED_PASSWORD_LENGTH) {
    throw new Error(`Vui lòng đặt SEED_USER_PASSWORD tối thiểu ${MIN_SEED_PASSWORD_LENGTH} ký tự trước khi tạo tài khoản.`);
  }
  assertBcryptSafePassword(password);

  const workflowUsernames = buildDepartmentAccounts('').map((account) => account.username);
  const activeSystemAdmin = await User.exists({
    role: 'ADMIN',
    isActive: { $ne: false },
    username: { $nin: workflowUsernames },
  });
  if (!activeSystemAdmin) {
    throw new Error('Phải tạo ít nhất một ADMIN hệ thống riêng trước khi seed/chuyển tài khoản HCTH.');
  }

  const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
  const accounts = buildDepartmentAccounts(passwordHash);

  await Promise.all(accounts.map((user) => {
    const {
      password: initialPassword,
      mustChangePassword,
      passwordVersion,
      passwordChangedAt,
      ...profile
    } = user;
    return User.updateOne(
      { username: user.username },
      {
        $set: profile,
        $setOnInsert: {
          password: initialPassword,
          mustChangePassword,
          passwordVersion,
          passwordChangedAt,
        },
      },
      { upsert: true },
    );
  }));

  let removedDeprecated = 0;
  if (pruneDeprecated) {
    const result = await User.deleteMany({ username: { $in: DEPRECATED_SEED_USERNAMES } });
    removedDeprecated = result.deletedCount || 0;
  }

  return {
    accountCount: accounts.length,
    departmentAccountCount: accounts.length - PERSONAL_APPROVER_ACCOUNTS.length,
    approverAccountCount: PERSONAL_APPROVER_ACCOUNTS.length,
    removedDeprecated,
    accounts: accounts.map(({ password: _password, ...account }) => account),
  };
}

export async function seedSystemAdminAccount(password, options = {}) {
  assertDevelopmentSharedPasswordSeed();
  if (!password || password.length < MIN_SEED_PASSWORD_LENGTH) {
    throw new Error(`Vui lòng đặt SEED_SYSTEM_ADMIN_PASSWORD tối thiểu ${MIN_SEED_PASSWORD_LENGTH} ký tự trước khi tạo quản trị hệ thống.`);
  }
  assertBcryptSafePassword(password);

  const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
  const account = buildSystemAdminAccount(passwordHash, options);
  if (!account.username) throw new Error('Tên đăng nhập quản trị hệ thống không được để trống.');
  const workflowUsernames = new Set(buildDepartmentAccounts('').map((item) => item.username));
  if (workflowUsernames.has(account.username)) {
    throw new Error('Tài khoản ADMIN hệ thống phải tách biệt tài khoản phòng ban và tài khoản phê duyệt.');
  }

  const {
    password: initialPassword,
    mustChangePassword,
    passwordVersion,
    passwordChangedAt,
    ...profile
  } = account;
  await User.updateOne(
    { username: account.username },
    {
      $set: profile,
      $setOnInsert: {
        password: initialPassword,
        mustChangePassword,
        passwordVersion,
        passwordChangedAt,
      },
    },
    { upsert: true },
  );
  const { password: _password, ...safeAccount } = account;
  return safeAccount;
}
