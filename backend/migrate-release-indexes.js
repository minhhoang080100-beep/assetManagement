import 'dotenv/config';
import mongoose from 'mongoose';
import { inspectMongoTarget, mongoTargetFingerprint } from './helpers/databaseSafety.js';
import {
  RELEASE_INDEX_MIGRATION_ID,
  applyReleaseIndexes,
  inspectReleaseCollections,
  inspectReleaseIndexJournal,
  inspectReleaseIndexes,
  releaseIndexConfirmation,
  releaseIndexResumeConfirmation,
} from './helpers/releaseIndexes.js';
import { sanitizeReleaseCliError } from './helpers/releasePreflight.js';

const args = new Set(process.argv.slice(2));
const unsupported = [...args].filter((arg) => !['--dry-run', '--apply', '--resume', '--json'].includes(arg));
const writeModeCount = ['--apply', '--resume'].filter((arg) => args.has(arg)).length;
if (unsupported.length > 0 || writeModeCount > 1 || (args.has('--dry-run') && writeModeCount > 0)) {
  console.error('Tham số không hợp lệ. Dùng đúng một trong --dry-run, --apply hoặc --resume; có thể thêm --json.');
  process.exit(1);
}

const resume = args.has('--resume');
const apply = args.has('--apply') || resume;
const uri = apply
  ? process.env.MIGRATION_MONGODB_URI
  : (process.env.AUDIT_MONGODB_URI || process.env.MIGRATION_MONGODB_URI);
if (!uri) {
  console.error(apply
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
  console.error('Migration release chỉ được phép chạy cho database asset-management.');
  process.exit(1);
}
const targetFingerprint = mongoTargetFingerprint(target);

const backupReference = String(process.env.RELEASE_BACKUP_REFERENCE || '').trim();
const migrationActor = String(process.env.RELEASE_MIGRATION_ACTOR || '').trim();
const expectedTargetFingerprint = String(process.env.RELEASE_EXPECTED_TARGET_FINGERPRINT || '').trim().toLowerCase();
const expectedAttemptId = String(process.env.RELEASE_EXPECTED_INDEX_ATTEMPT_ID || '').trim();
if (apply) {
  const expected = releaseIndexConfirmation(target.databaseName);
  if (process.env.CONFIRM_RELEASE_MIGRATION !== expected) {
    console.error(`Thiếu xác nhận chính xác CONFIRM_RELEASE_MIGRATION=${expected}`);
    process.exit(1);
  }
  if (backupReference.length < 8) {
    console.error('RELEASE_BACKUP_REFERENCE phải ghi rõ mã snapshot/backup đã kiểm tra trước migration.');
    process.exit(1);
  }
  if (migrationActor.length < 3) {
    console.error('RELEASE_MIGRATION_ACTOR phải ghi rõ tài khoản/người vận hành migration.');
    process.exit(1);
  }
  if (!/^[a-f0-9]{64}$/.test(expectedTargetFingerprint)
    || expectedTargetFingerprint !== targetFingerprint) {
    console.error('RELEASE_EXPECTED_TARGET_FINGERPRINT không khớp cluster/database đã dry-run; dừng migration.');
    process.exit(1);
  }
  if (resume) {
    const expectedResume = releaseIndexResumeConfirmation(target.databaseName);
    if (process.env.CONFIRM_RELEASE_INDEX_RESUME !== expectedResume) {
      console.error(`Thiếu xác nhận chính xác CONFIRM_RELEASE_INDEX_RESUME=${expectedResume}`);
      process.exit(1);
    }
    if (!expectedAttemptId) {
      console.error('Thiếu RELEASE_EXPECTED_INDEX_ATTEMPT_ID từ dry-run mới nhất; dừng resume.');
      process.exit(1);
    }
  }
}

const client = new mongoose.mongo.MongoClient(uri, {
  readPreference: 'primary',
  serverSelectionTimeoutMS: 10000,
});

try {
  await client.connect();
  const db = client.db(target.databaseName);
  const result = apply
    ? await applyReleaseIndexes(db, {
      backupReference,
      appliedBy: migrationActor,
      resume,
      expectedAttemptId,
    })
    : {
      migrationId: RELEASE_INDEX_MIGRATION_ID,
      dryRun: true,
      targetFingerprint,
      collections: await inspectReleaseCollections(db),
      indexes: await inspectReleaseIndexes(db),
      journal: await inspectReleaseIndexJournal(db),
    };

  if (args.has('--json')) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else if (apply) {
    console.log(result.alreadyApplied
      ? 'Migration index/collection đã được áp dụng trước đó và đang hợp lệ.'
      : `Đã tạo ${result.createdCollections.length} collection, ${result.created.length} index và ghi journal.`);
  } else {
    console.log(`RELEASE INDEX DRY-RUN — ${target.databaseName}`);
    console.log(`Target fingerprint: ${targetFingerprint}`);
    for (const collection of result.collections) {
      console.log(`${collection.exists ? 'PASS' : 'MISSING'} collection.${collection.name}`);
    }
    for (const index of result.indexes) {
      console.log(`${index.exists ? 'PASS' : 'MISSING'} ${index.collection}.${index.name}; duplicates=${index.duplicateCount}`);
    }
    if (result.journal) {
      console.log(`Journal: status=${result.journal.status}; attemptId=${result.journal.attemptId}; resumeCount=${result.journal.resumeCount}`);
    } else {
      console.log('Journal: chưa có lần apply nào.');
    }
    console.log('Dry-run không thay đổi dữ liệu, collection hoặc index.');
  }
} catch (error) {
  console.error(`Migration thất bại an toàn: ${sanitizeReleaseCliError(error?.message)}`);
  process.exitCode = 1;
} finally {
  await client.close().catch(() => {});
}
