import 'dotenv/config';
import { readFile, writeFile } from 'node:fs/promises';
import mongoose from 'mongoose';
import { inspectMongoTarget, mongoTargetFingerprint } from './helpers/databaseSafety.js';
import { sanitizeReleaseCliError } from './helpers/releasePreflight.js';
import { TRANSACTION_OPTIONS } from './helpers/transaction.js';
import {
  applyEquipmentCodePlan, readEquipmentCodePlan, validateEquipmentCodePlan, verifyEquipmentCodePlan,
} from './helpers/equipmentCodeMigration.js';

async function migrate() {
  const [mode, file, ...rest] = process.argv.slice(2);
  if (!['--plan', '--apply', '--verify'].includes(mode) || !file || rest.length) {
    throw new Error('Dùng --plan <bảng.json>, --apply <bảng.json> hoặc --verify <bảng.json>.');
  }
  const uri = process.env.MIGRATION_MONGODB_URI || (mode !== '--apply' && process.env.AUDIT_MONGODB_URI);
  const target = inspectMongoTarget(uri);
  if (target.isSystemDatabase || (target.databaseName !== 'asset-management' && !(target.isLocal && target.isDisposable))) {
    throw new Error('Chỉ chuyển mã trên asset-management hoặc một database thử nghiệm cục bộ có tên rõ ràng.');
  }
  const targetFingerprint = mongoTargetFingerprint(target);
  const actor = process.env.RELEASE_MIGRATION_ACTOR?.trim();
  const backupReference = process.env.RELEASE_BACKUP_REFERENCE?.trim();
  let plan;
  if (mode !== '--plan') {
    const manifest = JSON.parse(await readFile(file, 'utf8'));
    plan = manifest.plan;
    validateEquipmentCodePlan(plan);
    if (manifest.targetFingerprint !== targetFingerprint) throw new Error('Database đích khác nơi đã lập bảng đối chiếu.');
    if (mode === '--apply' && (process.env.CONFIRM_EQUIPMENT_CODE_MIGRATION !== plan.digest || !actor || !backupReference)) {
      throw new Error('Cần CONFIRM_EQUIPMENT_CODE_MIGRATION khớp digest, RELEASE_BACKUP_REFERENCE và RELEASE_MIGRATION_ACTOR để ghi.');
    }
  }
  const client = new mongoose.mongo.MongoClient(uri, { appName: 'qlts-equipment-code-migration', serverSelectionTimeoutMS: 12000 });
  try {
    await client.connect();
    const db = client.db(target.databaseName);
    const result = await client.withSession(async session => {
      if (mode === '--plan') {
        plan = await session.withTransaction(() => readEquipmentCodePlan(db, session), TRANSACTION_OPTIONS);
        // The operator keeps the mapping alongside the backup, outside source control.
        await writeFile(file, JSON.stringify({ targetFingerprint, plan }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
        return { planned: plan.entries.length, catalogCount: plan.catalogCount, departments: plan.reservations.length };
      }
      if (mode === '--verify') return session.withTransaction(() => verifyEquipmentCodePlan(db, session, plan), TRANSACTION_OPTIONS);
      const applied = await session.withTransaction(
        () => applyEquipmentCodePlan(db, session, plan, { actor, backupReference }), TRANSACTION_OPTIONS,
      );
      // Read a fresh committed snapshot, independent of the write transaction.
      const verified = await session.withTransaction(() => verifyEquipmentCodePlan(db, session, plan), TRANSACTION_OPTIONS);
      return { ...applied, ...verified };
    });
    console.log(JSON.stringify({ database: target.databaseName, digest: plan.digest, ...result }));
  } finally { await client.close(); }
}

try { await migrate(); }
catch (error) {
  console.error(sanitizeReleaseCliError(error));
  process.exitCode = 1;
}
