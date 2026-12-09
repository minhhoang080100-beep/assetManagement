import dotenv from 'dotenv';
import mongoose from 'mongoose';
import { inspectMongoTarget } from './helpers/databaseSafety.js';
import {
  AUDIT_COLLECTIONS,
  EXPECTED_UNIQUE_INDEXES,
  REVIEWED_PROCUREMENT_STATUSES,
  TRANSACTION_TOPOLOGIES,
  analyzeDataAudit,
  formatHumanAuditReport,
  formatSafeAuditFailure,
  retirementReviewRows,
  resolveAuditMongoUri,
} from './helpers/dataAudit.js';

dotenv.config({ quiet: true });

const DEFAULT_MAX_TIME_MS = 15_000;

function parseCliOptions(argv) {
  const options = {
    json: false,
    verbose: false,
    failOnBlocker: false,
    disposalReview: false,
    sampleLimit: 10,
  };
  for (const argument of argv) {
    if (argument === '--json') options.json = true;
    else if (argument === '--disposal-review') options.disposalReview = true;
    else if (argument === '--verbose') options.verbose = true;
    else if (argument === '--fail-on-blocker') options.failOnBlocker = true;
    else if (argument.startsWith('--sample-limit=')) {
      const value = Number(argument.slice('--sample-limit='.length));
      if (!Number.isInteger(value) || value < 1 || value > 100) {
        throw new Error('--sample-limit phải là số nguyên từ 1 đến 100.');
      }
      options.sampleLimit = value;
    } else {
      throw new Error('Tham số hỗ trợ: --json, --verbose, --fail-on-blocker, --sample-limit=N hoặc --disposal-review.');
    }
  }
  if (options.disposalReview && (options.verbose || options.failOnBlocker || argv.some(arg => arg.startsWith('--sample-limit=')))) {
    throw new Error('--disposal-review xuất toàn bộ danh sách đối chiếu. Chạy riêng các tùy chọn của báo cáo tổng hợp.');
  }
  return options;
}

async function readDocuments(
  db,
  collectionsPresent,
  collectionName,
  filter,
  projection,
  maxTimeMS,
  session,
) {
  if (!collectionsPresent.has(collectionName)) return [];
  return db.collection(collectionName)
    .find(filter, { projection, maxTimeMS, session })
    .toArray();
}

async function collectSnapshot(connection, databaseName, maxTimeMS, disposalReview) {
  const db = connection.db;
  const collectionInfo = await db.listCollections({}, { nameOnly: true }).toArray();
  const collectionsPresent = new Set(collectionInfo.map((item) => item.name));
  const indexCollections = disposalReview ? [] : [...new Set(EXPECTED_UNIQUE_INDEXES.map((item) => item.collection))];
  const indexes = {};
  const indexReadErrors = [];

  for (const collectionName of indexCollections) {
    if (!collectionsPresent.has(collectionName)) {
      indexes[collectionName] = [];
      continue;
    }
    try {
      indexes[collectionName] = await db.collection(collectionName).indexes({ maxTimeMS });
    } catch {
      indexes[collectionName] = [];
      indexReadErrors.push(collectionName);
    }
  }

  const collectData = async (session) => {
    // MongoDB drivers do not support parallel operations in one transaction.
    // Keep these reads sequential so every collection belongs to one snapshot.
    const equipment = await readDocuments(db, collectionsPresent, AUDIT_COLLECTIONS.equipment, {}, {
      _id: 1, code: 1, legacyCode: 1, importedCode: 1, name: 1, department: 1, status: 1, archivedAt: 1,
      'history.type': 1,
      ...(!disposalReview && { procurementSource: 1, workflowReservation: 1 }),
    }, maxTimeMS, session);
    const disposals = await readDocuments(db, collectionsPresent, AUDIT_COLLECTIONS.disposals,
      disposalReview ? { status: 'Đã thanh lý' } : {}, {
        equipmentId: 1, equipmentCode: 1, department: 1, status: 1,
        ...(!disposalReview && { activeEquipmentId: 1, equipmentName: 1, rejectionReason: 1, rejectedBy: 1, rejectedDate: 1, archivedAt: 1 }),
      }, maxTimeMS, session);
    if (disposalReview) return { equipment, disposals };
    const users = await readDocuments(db, collectionsPresent, AUDIT_COLLECTIONS.users, {}, {
      _id: 1,
      username: 1,
      password: 1,
      passwordVersion: 1,
      mustChangePassword: 1,
      role: 1,
      department: 1,
      isActive: 1,
      approvalDelegation: 1,
    }, maxTimeMS, session);
    const repairs = await readDocuments(db, collectionsPresent, AUDIT_COLLECTIONS.repairs, {}, {
      _id: 1, reqCode: 1, equipmentId: 1, equipmentCode: 1, equipmentName: 1,
      department: 1, status: 1, archivedAt: 1, rejectionReason: 1, rejectedBy: 1, rejectedDate: 1,
    }, maxTimeMS, session);
    const maintenancePlans = await readDocuments(db, collectionsPresent, AUDIT_COLLECTIONS.maintenance, {}, {
      _id: 1, title: 1, department: 1, status: 1, archivedAt: 1,
      'items._id': 1, 'items.equipmentId': 1, 'items.equipmentCode': 1,
      'items.equipmentName': 1, 'items.department': 1, 'items.status': 1, 'items.scheduledDate': 1,
    }, maxTimeMS, session);
    const procurements = await readDocuments(db, collectionsPresent, AUDIT_COLLECTIONS.procurements, {
      $or: [
        { status: 'Từ chối' },
        { archivedAt: null, status: { $in: REVIEWED_PROCUREMENT_STATUSES } },
      ],
    }, {
      _id: 1, title: 1, department: 1, status: 1, rejectionReason: 1, rejectedBy: 1, rejectedDate: 1,
      archivedAt: 1, estimatedCost: 1, contractNumber: 1, contractAttachment: 1,
      commercialSubmittedAt: 1, contractApprovedAt: 1, contractApprovedBy: 1,
      selectedSupplier: 1, 'quotations.supplier': 1, 'quotations.price': 1,
    }, maxTimeMS, session);
    const procurementNotices = await readDocuments(db, collectionsPresent, AUDIT_COLLECTIONS.procurementNotices, {}, {
      _id: 1, targetYear: 1,
    }, maxTimeMS, session);
    const auditOutboxPendingCount = collectionsPresent.has(AUDIT_COLLECTIONS.auditOutboxes)
      ? await db.collection(AUDIT_COLLECTIONS.auditOutboxes).countDocuments({}, { maxTimeMS, session })
      : 0;
    return {
      users,
      equipment,
      repairs,
      maintenancePlans,
      disposals,
      procurements,
      procurementNotices,
      auditOutboxPendingCount,
    };
  };

  const topologyType = connection.getClient?.()?.topology?.description?.type || 'Unknown';
  let data;
  let consistentSnapshot = false;
  if (TRANSACTION_TOPOLOGIES.has(topologyType)) {
    const session = connection.getClient().startSession();
    try {
      await session.withTransaction(async () => {
        data = await collectData(session);
      }, {
        readConcern: { level: 'snapshot' },
        readPreference: 'primary',
        writeConcern: { w: 'majority' },
        maxCommitTimeMS: maxTimeMS,
      });
      consistentSnapshot = true;
    } finally {
      await session.endSession();
    }
  } else {
    data = await collectData(undefined);
  }

  return {
    databaseName,
    topologyType,
    consistentSnapshot,
    collectionsPresent: [...collectionsPresent],
    indexes,
    indexReadErrors,
    ...data,
  };
}

async function main() {
  let options;
  let uri;
  let target;
  try {
    options = parseCliOptions(process.argv.slice(2));
    uri = resolveAuditMongoUri(process.env);
    target = inspectMongoTarget(uri);
    if (target.isSystemDatabase) throw new Error('Không audit database hệ thống admin/config/local.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
    return;
  }

  const configuredMaxTime = Number(process.env.AUDIT_MAX_TIME_MS || DEFAULT_MAX_TIME_MS);
  const maxTimeMS = Number.isInteger(configuredMaxTime) && configuredMaxTime >= 1_000
    ? Math.min(configuredMaxTime, 120_000)
    : DEFAULT_MAX_TIME_MS;
  let connection;
  try {
    connection = mongoose.createConnection(uri, {
      appName: 'asset-management-read-only-audit',
      autoCreate: false,
      autoIndex: false,
      maxPoolSize: 2,
      minPoolSize: 0,
      readConcern: { level: 'majority' },
      readPreference: 'primaryPreferred',
      retryWrites: false,
      serverSelectionTimeoutMS: maxTimeMS,
    });
    await connection.asPromise();
    const snapshot = await collectSnapshot(connection, target.databaseName, maxTimeMS, options.disposalReview);
    if (options.disposalReview) {
      if (!snapshot.consistentSnapshot) throw new Error('Cần snapshot nhất quán để xuất danh sách đối chiếu.');
      const rows = retirementReviewRows(snapshot.equipment, snapshot.disposals);
      console.log(JSON.stringify({ database: target.databaseName, generatedAt: new Date(), count: rows.length, rows }));
      return;
    }
    const report = analyzeDataAudit(snapshot, { sampleLimit: options.sampleLimit });
    console.log(options.json
      ? JSON.stringify(report, null, 2)
      : formatHumanAuditReport(report, { includePassed: options.verbose }));
    if (options.failOnBlocker && report.summary.blockers > 0) process.exitCode = 2;
  } catch (error) {
    console.error(formatSafeAuditFailure(error));
    process.exitCode = 1;
  } finally {
    if (connection) await connection.close().catch(() => undefined);
  }
}

await main();
