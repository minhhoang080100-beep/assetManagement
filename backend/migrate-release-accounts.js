import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcrypt';
import mongoose from 'mongoose';
import { inspectMongoTarget, mongoTargetFingerprint } from './helpers/databaseSafety.js';
import {
  RELEASE_ACCOUNT_MIGRATION_ID,
  buildReleaseAccountPlan,
  buildReleaseManifest,
  inspectReleaseAccountState,
  releaseAccountConfirmation,
  releaseAccountSourceFingerprint,
  validateReleaseManifestPath,
  writeReleaseManifestExclusive,
} from './helpers/releaseAccounts.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(__dirname, '..');
const USER_PROJECTION = {
  _id: 1,
  username: 1,
  fullName: 1,
  role: 1,
  department: 1,
  isActive: 1,
  passwordVersion: 1,
  mustChangePassword: 1,
  updatedAt: 1,
};

function parseArguments(argv) {
  const args = new Set(argv);
  const unsupported = [...args].filter((arg) => !['--dry-run', '--apply', '--json'].includes(arg));
  if (unsupported.length > 0 || (args.has('--dry-run') && args.has('--apply'))) {
    throw new Error('Tham số không hợp lệ. Chỉ dùng --dry-run, --apply và --json.');
  }
  return { apply: args.has('--apply'), json: args.has('--json') };
}

function safeErrorMessage(error) {
  return String(error?.message || 'Lỗi không xác định')
    .replace(/mongodb(?:\+srv)?:\/\/[^@\s]+@/gi, 'mongodb://***@')
    .replace(/T!1a[A-Za-z0-9_-]+/g, '[REDACTED]');
}

function assertTransactionTopology(hello) {
  if (!hello?.setName && hello?.msg !== 'isdbgrid') {
    throw new Error('Migration tài khoản chỉ chạy trên replica set/Atlas hoặc sharded cluster có transaction.');
  }
  if (!hello.logicalSessionTimeoutMinutes) {
    throw new Error('MongoDB không báo hỗ trợ session; dừng migration tài khoản.');
  }
}

async function hashPlanPasswords(plan, concurrency = 4) {
  const hashes = new Map();
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, plan.accounts.length) }, async () => {
    while (cursor < plan.accounts.length) {
      const index = cursor;
      cursor += 1;
      const account = plan.accounts[index];
      const hash = await bcrypt.hash(account.temporaryPassword, 12);
      hashes.set(account.username, hash);
    }
  });
  await Promise.all(workers);
  return hashes;
}

async function readUsers(db, session) {
  return db.collection('users').find({}, { projection: USER_PROJECTION, session }).toArray();
}

async function applyRotation(client, db, {
  plan,
  passwordHashes,
  manifestResult,
  backupReference,
  appliedBy,
  generatedAt,
}) {
  const session = client.startSession();
  try {
    await session.withTransaction(async () => {
      const currentUsers = await readUsers(db, session);
      if (releaseAccountSourceFingerprint(currentUsers) !== plan.sourceFingerprint) {
        throw new Error('Danh sách tài khoản đã thay đổi sau dry-run; không áp dụng manifest cũ.');
      }

      const journal = db.collection('release_migrations');
      const existingJournal = await journal.findOne(
        { migrationId: RELEASE_ACCOUNT_MIGRATION_ID },
        { session, projection: { _id: 1, status: 1 } },
      );
      if (existingJournal) {
        throw new Error('Journal migration tài khoản đã tồn tại; dừng để xác minh trạng thái.');
      }
      await journal.insertOne({
        _id: RELEASE_ACCOUNT_MIGRATION_ID,
        migrationId: RELEASE_ACCOUNT_MIGRATION_ID,
        status: 'applying',
        backupReference,
        appliedBy,
        startedAt: generatedAt,
        manifestSha256: manifestResult.sha256,
        manifestFilename: path.basename(manifestResult.outputPath),
      }, { session });

      const usersCollection = db.collection('users');
      for (const account of plan.accounts) {
        const password = passwordHashes.get(account.username);
        if (!password) throw new Error('Thiếu password hash nội bộ; transaction bị hủy.');
        const passwordFields = {
          password,
          passwordVersion: account.nextPasswordVersion,
          mustChangePassword: true,
          passwordChangedAt: generatedAt,
          updatedAt: generatedAt,
        };
        const isReleaseRole = ['system_admin', 'admin_hcth'].includes(account.username);

        if (account.existing) {
          const profileFields = isReleaseRole ? {
            username: account.username,
            fullName: account.fullName,
            role: account.role,
            department: account.department,
            isActive: true,
          } : {};
          const result = await usersCollection.updateOne(
            { _id: account.id },
            { $set: { ...passwordFields, ...profileFields } },
            { session },
          );
          if (result.matchedCount !== 1) {
            throw new Error(`Tài khoản ${account.username} thay đổi trong lúc migration; transaction bị hủy.`);
          }
        } else {
          await usersCollection.insertOne({
            username: account.username,
            password,
            passwordVersion: account.nextPasswordVersion,
            mustChangePassword: true,
            passwordChangedAt: generatedAt,
            fullName: account.fullName,
            role: account.role,
            department: account.department,
            isActive: true,
            approvalDelegation: { isActive: false, scopes: [] },
            createdAt: generatedAt,
            updatedAt: generatedAt,
          }, { session });
        }
      }

      const finalUsers = await usersCollection.find({}, {
        projection: {
          username: 1,
          password: 1,
          passwordVersion: 1,
          mustChangePassword: 1,
          role: 1,
          isActive: 1,
        },
        session,
      }).toArray();
      if (finalUsers.length !== plan.finalAccountCount) {
        throw new Error('Số tài khoản sau migration không khớp kế hoạch; transaction bị hủy.');
      }
      if (finalUsers.some((user) => !Number.isInteger(user.passwordVersion)
        || user.passwordVersion < 1 || user.mustChangePassword !== true || !user.password)) {
        throw new Error('Không xác minh được cờ đổi mật khẩu/phiên; transaction bị hủy.');
      }
      if (new Set(finalUsers.map((user) => String(user.password))).size !== finalUsers.length) {
        throw new Error('Password hash sau migration không duy nhất; transaction bị hủy.');
      }
      const activeAdmins = finalUsers.filter((user) => user.role === 'ADMIN' && user.isActive !== false);
      const activeHcth = finalUsers.filter((user) => user.role === 'HCTH' && user.isActive !== false);
      if (!activeAdmins.some((user) => user.username === 'system_admin')
        || !activeHcth.some((user) => user.username === 'admin_hcth')) {
        throw new Error('Không xác minh được ADMIN hệ thống và HCTH tách biệt; transaction bị hủy.');
      }

      const journalResult = await journal.updateOne(
        { _id: RELEASE_ACCOUNT_MIGRATION_ID, status: 'applying' },
        {
          $set: {
            status: 'completed',
            completedAt: new Date(),
            accountCount: finalUsers.length,
            createdUsernames: plan.createdUsernames,
            roleChanges: plan.roleChanges,
          },
        },
        { session },
      );
      if (journalResult.modifiedCount !== 1) {
        throw new Error('Không hoàn tất được journal migration; transaction bị hủy.');
      }
    }, {
      readConcern: { level: 'snapshot' },
      writeConcern: { w: 'majority' },
      readPreference: 'primary',
      maxCommitTimeMS: 30_000,
    });
  } finally {
    await session.endSession();
  }
}

let options;
try {
  options = parseArguments(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

const uri = options.apply
  ? process.env.MIGRATION_MONGODB_URI
  : (process.env.AUDIT_MONGODB_URI || process.env.MIGRATION_MONGODB_URI);
if (!uri) {
  console.error(options.apply
    ? 'Thiếu MIGRATION_MONGODB_URI cho migration ghi.'
    : 'Thiếu AUDIT_MONGODB_URI hoặc MIGRATION_MONGODB_URI cho dry-run.');
  process.exit(1);
}

let target;
try {
  target = inspectMongoTarget(uri);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
if (target.databaseName !== 'asset-management') {
  console.error('Migration tài khoản release chỉ được phép cho database asset-management.');
  process.exit(1);
}
const targetFingerprint = mongoTargetFingerprint(target);

const backupReference = String(process.env.RELEASE_BACKUP_REFERENCE || '').trim();
const appliedBy = String(process.env.RELEASE_MIGRATION_ACTOR || '').trim();
const expectedTargetFingerprint = String(process.env.RELEASE_EXPECTED_TARGET_FINGERPRINT || '').trim().toLowerCase();
const expectedSourceFingerprint = String(process.env.RELEASE_EXPECTED_SOURCE_FINGERPRINT || '').trim().toLowerCase();
let manifestPath;
if (options.apply) {
  const expected = releaseAccountConfirmation(target.databaseName);
  if (process.env.CONFIRM_RELEASE_ACCOUNT_MIGRATION !== expected) {
    console.error(`Thiếu xác nhận chính xác CONFIRM_RELEASE_ACCOUNT_MIGRATION=${expected}`);
    process.exit(1);
  }
  if (backupReference.length < 8) {
    console.error('RELEASE_BACKUP_REFERENCE phải ghi rõ mã backup đã khôi phục thử.');
    process.exit(1);
  }
  if (appliedBy.length < 3) {
    console.error('RELEASE_MIGRATION_ACTOR phải ghi rõ người thực hiện.');
    process.exit(1);
  }
  if (!/^[a-f0-9]{64}$/.test(expectedTargetFingerprint)
    || expectedTargetFingerprint !== targetFingerprint) {
    console.error('RELEASE_EXPECTED_TARGET_FINGERPRINT không khớp cluster/database đã dry-run; dừng migration.');
    process.exit(1);
  }
  if (!/^[a-f0-9]{64}$/.test(expectedSourceFingerprint)) {
    console.error('Thiếu RELEASE_EXPECTED_SOURCE_FINGERPRINT hợp lệ từ kết quả dry-run đã duyệt.');
    process.exit(1);
  }
  try {
    manifestPath = validateReleaseManifestPath(
      String(process.env.RELEASE_ACCOUNT_MANIFEST_PATH || '').trim(),
      repositoryRoot,
    );
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}

const client = new mongoose.mongo.MongoClient(uri, {
  readPreference: 'primary',
  serverSelectionTimeoutMS: 10_000,
  retryWrites: true,
});
let manifestResult;

try {
  await client.connect();
  const db = client.db(target.databaseName);
  const users = await readUsers(db);
  const state = inspectReleaseAccountState(users);
  const prior = await db.collection('release_migrations').findOne({
    migrationId: RELEASE_ACCOUNT_MIGRATION_ID,
    status: 'completed',
  }, { projection: { _id: 1, status: 1, completedAt: 1, accountCount: 1 } });

  if (!options.apply) {
    const result = {
      migrationId: RELEASE_ACCOUNT_MIGRATION_ID,
      dryRun: true,
      targetFingerprint,
      alreadyApplied: Boolean(prior),
      ...state,
      plannedSystemAdminCreate: !state.systemAdminPresent,
      plannedHcthCreate: !state.hcthPresent,
      plannedRoleChanges: [
        ...(!state.systemAdminReady ? ['system_admin -> ADMIN active'] : []),
        ...(!state.hcthReady ? ['admin_hcth -> HCTH active'] : []),
      ],
    };
    if (options.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    else {
      console.log(`RELEASE ACCOUNT DRY-RUN — ${target.databaseName}`);
      console.log(`Tài khoản hiện có: ${state.accountCount}`);
      console.log(`system_admin sẵn sàng: ${state.systemAdminReady ? 'yes' : 'no'}`);
      console.log(`admin_hcth role HCTH sẵn sàng: ${state.hcthReady ? 'yes' : 'no'}`);
      console.log(`passwordVersion thiếu/không hợp lệ: ${state.invalidPasswordVersionCount}`);
      console.log(`Target fingerprint: ${targetFingerprint}`);
      console.log(`Source fingerprint: ${state.sourceFingerprint}`);
      console.log('Dry-run không sinh mật khẩu, không ghi file và không thay đổi database.');
    }
  } else if (prior) {
    if (!state.systemAdminReady || !state.hcthReady || state.invalidPasswordVersionCount > 0) {
      throw new Error('Journal báo đã hoàn tất nhưng trạng thái tài khoản không còn hợp lệ; dừng để kiểm tra thủ công.');
    }
    const result = {
      migrationId: RELEASE_ACCOUNT_MIGRATION_ID,
      alreadyApplied: true,
      accountCount: prior.accountCount,
      completedAt: prior.completedAt,
    };
    if (options.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    else console.log('Migration tài khoản đã hoàn tất trước đó; không sinh lại mật khẩu.');
  } else {
    if (state.sourceFingerprint !== expectedSourceFingerprint) {
      throw new Error('Fingerprint tài khoản không khớp dry-run đã duyệt; dữ liệu hoặc cluster có thể đã thay đổi.');
    }
    const hello = await db.admin().command({ hello: 1 }, { maxTimeMS: 10_000 });
    assertTransactionTopology(hello);
    const plan = buildReleaseAccountPlan(users);
    const generatedAt = new Date();
    const passwordHashes = await hashPlanPasswords(plan);
    const manifest = buildReleaseManifest(plan, generatedAt);

    // The manifest must exist and be fsync-verified before the first database
    // write. Otherwise a successful rotation could leave no recoverable way to
    // distribute the one-time passwords.
    manifestResult = await writeReleaseManifestExclusive({
      outputPath: manifestPath,
      repositoryRoot,
      manifest,
    });

    await applyRotation(client, db, {
      plan,
      passwordHashes,
      manifestResult,
      backupReference,
      appliedBy,
      generatedAt,
    });

    const result = {
      migrationId: RELEASE_ACCOUNT_MIGRATION_ID,
      alreadyApplied: false,
      accountCount: plan.finalAccountCount,
      createdUsernames: plan.createdUsernames,
      roleChanges: plan.roleChanges,
      manifestPath: manifestResult.outputPath,
      manifestSha256: manifestResult.sha256,
    };
    if (options.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    else {
      console.log(`Đã xoay mật khẩu cho ${plan.finalAccountCount} tài khoản trong một transaction.`);
      console.log(`Manifest tối mật đã ghi tại: ${manifestResult.outputPath}`);
      console.log('Phân phối riêng từng mật khẩu, buộc đổi khi đăng nhập, sau đó xóa manifest an toàn.');
    }
  }
} catch (error) {
  console.error(`Migration tài khoản thất bại an toàn: ${safeErrorMessage(error)}`);
  if (manifestResult) {
    console.error('Manifest đã được tạo nhưng không xác nhận được commit. Không phân phối; kiểm tra journal trước khi xử lý file.');
  }
  process.exitCode = 1;
} finally {
  await client.close().catch(() => undefined);
}
