import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import { inspectMongoTarget, mongoTargetFingerprint } from './helpers/databaseSafety.js';
import {
  applyEquipmentCodePlan, equipmentCodeReceiptId, readEquipmentCodePlan, validateEquipmentCodePlan, verifyEquipmentCodePlan,
} from './helpers/equipmentCodeMigration.js';
import {
  applyReleaseIndexes, findReleaseIndexJournal, inspectReleaseCollections, inspectReleaseIndexes, releaseIndexJournalAttemptId,
} from './helpers/releaseIndexes.js';
import { sanitizeReleaseCliError } from './helpers/releasePreflight.js';
import { TRANSACTION_OPTIONS } from './helpers/transaction.js';

const serviceId = 'srv-dc78a7rrjlhs7396v0p0';
const officialOrigin = 'https://cang-nghe-tinh-qlts-api.onrender.com';
const formats = {
  target: /^[a-f0-9]{64}$/, commit: /^[a-f0-9]{40}$/, digest: /^[a-f0-9]{64}$/,
  'index-attempt': /^(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|LEGACY_NO_ATTEMPT_ID)$/,
  backup: /^[A-Za-z0-9_.:-]{8,160}$/, actor: /^[A-Za-z0-9_.@-]{3,100}$/,
};

// This entrypoint deliberately does not load .env or take a URI as an argument.
export function providerCutoverSettings(args, env) {
  const options = Object.fromEntries(Object.keys(formats).map(key => [key, { type: 'string' }]));
  const { values, tokens } = parseArgs({ args, options, tokens: true });
  for (const [key, format] of Object.entries(formats)) {
    if (tokens.filter(token => token.name === key).length !== 1 || !format.test(values[key])) {
      throw new Error(`Tham số --${key} thiếu, trùng hoặc sai định dạng.`);
    }
  }
  if (env.RENDER !== 'true' || env.RENDER_SERVICE_ID !== serviceId || env.NODE_ENV !== 'production'
    || env.RELEASE_MAINTENANCE_MODE !== 'true' || env.RELEASE_ADMIN_PILOT !== 'false') {
    throw new Error('Chỉ chạy lệnh chuyển mã trong dịch vụ Render chính thức đang bảo trì toàn bộ.');
  }
  if (env.RENDER_GIT_COMMIT !== values.commit) throw new Error('Commit đang chạy khác commit đã duyệt.');
  const target = inspectMongoTarget(env.MONGODB_URI);
  if (target.databaseName !== 'asset-management' || mongoTargetFingerprint(target) !== values.target) {
    throw new Error('Fingerprint cluster hoặc tên database khác đích đã duyệt.');
  }
  return values;
}

export function checkIndexAttempt(journal, approval) {
  if (!journal || journal.status !== 'completed') throw new Error('Journal chỉ mục chưa hoàn tất. Cần kiểm tra trước khi tiếp tục.');
  if (releaseIndexJournalAttemptId(journal) === approval['index-attempt']) return;
  // After DDL commits, a process can restart before the business transaction starts.
  const preceding = journal.resumeHistory?.at(-1);
  if (preceding?.previousAttemptId !== approval['index-attempt'] || journal.appliedBy !== approval.actor
    || journal.backupReference !== approval.backup) throw new Error('Lần chạy migration chỉ mục không khớp lần đã đối chiếu.');
}

async function checkPublicMaintenance() {
  // Render keeps the previous instance serving during a rolling deploy. Its write gate
  // must already be closed before this candidate can change production records.
  const probe = path => fetch(officialOrigin + path, {
    redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15000),
  });
  const [ready, blocked] = await Promise.all([probe('/health/ready'), probe('/api/equipments')]);
  if (!ready.ok || blocked.status !== 503) throw new Error('Backend chính thức chưa đóng ghi trong cửa sổ bảo trì.');
  const [health, gate] = await Promise.all([ready.json(), blocked.json()]);
  if (health.status !== 'ready' || health.maintenance !== true || health.adminPilot || gate.code !== 'RELEASE_MAINTENANCE') {
    throw new Error('Chưa xác minh được trạng thái bảo trì toàn bộ trên backend chính thức.');
  }
}

export async function runCutover(client, approval, verifyMaintenance = checkPublicMaintenance) {
  const db = client.db('asset-management');
  const receiptId = equipmentCodeReceiptId(approval.digest);
  const journal = await findReleaseIndexJournal(db);
  checkIndexAttempt(journal, approval);
  const indexes = await inspectReleaseIndexes(db);
  if (indexes.some(index => index.duplicateCount)) throw new Error('Có khóa trùng trong danh mục chỉ mục release.');
  const collections = await inspectReleaseCollections(db);
  const missingDdl = indexes.some(index => !index.exists) || collections.some(collection => !collection.exists);
  return client.withSession(async session => {
    const snapshot = work => session.withTransaction(work, TRANSACTION_OPTIONS);
    const receipt = await db.collection('release_migrations').findOne({ _id: receiptId });
    if (receipt) {
      if (missingDdl || receipt.digest !== approval.digest || receipt.plan?.digest !== approval.digest
        || receipt.backupReference !== approval.backup || receipt.appliedBy !== approval.actor) {
        throw new Error('Biên nhận chuyển mã hoặc cấu trúc đã khác lần phê duyệt.');
      }
      validateEquipmentCodePlan(receipt.plan);
      const verified = await snapshot(() => verifyEquipmentCodePlan(db, session, receipt.plan));
      return { alreadyApplied: true, ...verified };
    }
    const plan = await snapshot(() => readEquipmentCodePlan(db, session));
    validateEquipmentCodePlan(plan);
    if (!plan.entries.length || plan.digest !== approval.digest) {
      throw new Error('Dữ liệu hoặc bộ đếm đã đổi so với bảng đã duyệt. Dừng trước khi cập nhật chỉ mục.');
    }
    await verifyMaintenance();
    if (missingDdl) {
      await applyReleaseIndexes(db, { backupReference: approval.backup, appliedBy: approval.actor,
        resume: true, expectedAttemptId: approval['index-attempt'] });
    }
    const applied = await snapshot(() => applyEquipmentCodePlan(db, session, plan, {
      actor: approval.actor, backupReference: approval.backup,
    }));
    const verified = await snapshot(() => verifyEquipmentCodePlan(db, session, plan));
    return { ...applied, ...verified };
  });
}

async function main() {
  const approval = providerCutoverSettings(process.argv.slice(2), process.env);
  const client = new mongoose.mongo.MongoClient(process.env.MONGODB_URI, {
    appName: 'qlts-render-equipment-code-cutover', serverSelectionTimeoutMS: 12000, readPreference: 'primary',
  });
  try {
    await client.connect();
    const result = await runCutover(client, approval);
    console.log(JSON.stringify({ digest: approval.digest, commit: approval.commit, ...result }));
  } finally { await client.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(sanitizeReleaseCliError(error.message)); process.exitCode = 1; });
}
