import crypto from 'node:crypto';

export const RELEASE_INDEX_MIGRATION_ID = '2026-11-23-required-unique-indexes-v1';
export const RELEASE_INDEX_LEGACY_ATTEMPT_ID = 'LEGACY_NO_ATTEMPT_ID';
export const REQUIRED_RELEASE_COLLECTIONS = Object.freeze(['auditoutboxes', 'inventorycampaigns', 'disposalobservations', 'assetlocations', 'equipmentsupplements']);

const singleUniqueIndex = (collection, field) => Object.freeze({
  collection,
  key: Object.freeze({ [field]: 1 }),
  options: Object.freeze({ unique: true, name: `${field}_1` }),
});

export const REQUIRED_RELEASE_INDEXES = Object.freeze([
  singleUniqueIndex('counters', 'key'),
  singleUniqueIndex('users', 'username'),
  singleUniqueIndex('equipment', 'code'),
  Object.freeze({
    collection: 'equipment',
    key: Object.freeze({ legacyCode: 1 }),
    options: Object.freeze({ unique: true, sparse: true, name: 'legacyCode_1' }),
  }),
  singleUniqueIndex('equipmentdepartments', 'prefix'),
  singleUniqueIndex('repairrequests', 'reqCode'),
  singleUniqueIndex('procurementnotices', 'targetYear'),
  Object.freeze({
    collection: 'disposalrequests',
    key: Object.freeze({ activeEquipmentId: 1 }),
    options: Object.freeze({ unique: true, sparse: true, name: 'unique_active_disposal_per_equipment' }),
  }),
  Object.freeze({
    collection: 'equipment',
    key: Object.freeze({
      'procurementSource.requestId': 1,
      'procurementSource.itemId': 1,
      'procurementSource.unitIndex': 1,
    }),
    options: Object.freeze({
      unique: true,
      partialFilterExpression: Object.freeze({ 'procurementSource.requestId': Object.freeze({ $exists: true }) }),
      name: 'unique_procurement_import_unit',
    }),
  }),
  Object.freeze({
    collection: 'auditlogs',
    key: Object.freeze({ eventId: 1 }),
    options: Object.freeze({ unique: true, sparse: true, name: 'unique_audit_event_id' }),
  }),
]);

const stableObject = (value) => {
  if (Array.isArray(value)) return value.map(stableObject);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableObject(value[key])]));
};

const sameObject = (left, right) => JSON.stringify(stableObject(left)) === JSON.stringify(stableObject(right));

export function indexMatches(index, expected) {
  return JSON.stringify(Object.entries(index?.key || {})) === JSON.stringify(Object.entries(expected.key))
    && index?.unique === true
    && Boolean(index?.sparse) === Boolean(expected.options?.sparse)
    && sameObject(index?.partialFilterExpression || null, expected.options?.partialFilterExpression || null);
}

export function releaseIndexConfirmation(databaseName) {
  return `APPLY_INDEXES:${databaseName}:${RELEASE_INDEX_MIGRATION_ID}`;
}

export function releaseIndexResumeConfirmation(databaseName) {
  return `RESUME_INDEXES:${databaseName}:${RELEASE_INDEX_MIGRATION_ID}`;
}

export function releaseIndexJournalAttemptId(journalEntry) {
  return journalEntry?.attemptId || RELEASE_INDEX_LEGACY_ATTEMPT_ID;
}

export const findReleaseIndexJournal = (db) => db.collection('release_migrations').findOne({
  $or: [{ _id: RELEASE_INDEX_MIGRATION_ID }, { migrationId: RELEASE_INDEX_MIGRATION_ID }],
});

export async function inspectReleaseIndexJournal(db) {
  const entry = await findReleaseIndexJournal(db);
  if (!entry) return null;
  return {
    migrationId: RELEASE_INDEX_MIGRATION_ID,
    status: entry.status || 'unknown',
    attemptId: releaseIndexJournalAttemptId(entry),
    resumeCount: Number(entry.resumeCount || 0),
    startedAt: entry.startedAt || null,
    resumedAt: entry.resumedAt || null,
    appliedAt: entry.appliedAt || null,
    failedAt: entry.failedAt || null,
  };
}

async function findDuplicateKeys(collection, definition) {
  const fields = Object.keys(definition.key);
  if (fields.length === 1) {
    const [field] = fields;
    const indexedValue = `$${field}`;
    // Non-sparse unique indexes include missing fields as null. Sparse ones
    // skip missing fields but still include explicit null.
    const sparse = definition.options.sparse;
    return collection.aggregate([
      ...(sparse ? [{ $match: { [field]: { $exists: true } } }] : []),
      { $group: { _id: sparse ? indexedValue : { $ifNull: [indexedValue, null] }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $limit: 20 },
    ]).toArray();
  }
  return collection.aggregate([
    { $match: { 'procurementSource.requestId': { $exists: true } } },
    {
      $group: {
        _id: {
          requestId: { $ifNull: ['$procurementSource.requestId', null] },
          itemId: { $ifNull: ['$procurementSource.itemId', null] },
          unitIndex: { $ifNull: ['$procurementSource.unitIndex', null] },
        },
        count: { $sum: 1 },
      },
    },
    { $match: { count: { $gt: 1 } } },
    { $limit: 20 },
  ]).toArray();
}

export async function inspectReleaseIndexes(db, definitions = REQUIRED_RELEASE_INDEXES) {
  const collectionNames = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((entry) => entry.name));
  const results = [];
  for (const definition of definitions) {
    const collectionExists = collectionNames.has(definition.collection);
    const collection = db.collection(definition.collection);
    const indexes = collectionExists ? await collection.listIndexes().toArray() : [];
    const duplicates = collectionExists ? await findDuplicateKeys(collection, definition) : [];
    results.push({
      collection: definition.collection,
      name: definition.options.name,
      exists: indexes.some((index) => indexMatches(index, definition)),
      duplicateCount: duplicates.length,
      duplicateSamples: duplicates,
    });
  }
  return results;
}

export async function inspectReleaseCollections(db) {
  const collectionNames = new Set(
    (await db.listCollections({}, { nameOnly: true }).toArray()).map((entry) => entry.name),
  );
  return REQUIRED_RELEASE_COLLECTIONS.map((name) => ({
    name,
    exists: collectionNames.has(name),
  }));
}

export async function applyReleaseIndexes(db, {
  backupReference,
  appliedBy = 'release-migration',
  resume = false,
  expectedAttemptId = '',
}) {
  const before = await inspectReleaseIndexes(db);
  const beforeCollections = await inspectReleaseCollections(db);
  const duplicateResult = before.find((result) => result.duplicateCount > 0);
  if (duplicateResult) {
    throw new Error(`Không thể tạo index ${duplicateResult.name}: dữ liệu đang trùng khóa.`);
  }

  const journal = db.collection('release_migrations');
  const prior = await findReleaseIndexJournal(db);
  const activeAttemptId = crypto.randomUUID();
  if (prior) {
    if (prior.status === 'completed'
      && before.every((result) => result.exists)
      && beforeCollections.every((result) => result.exists)) {
      return {
        alreadyApplied: true,
        before,
        after: before,
        beforeCollections,
        afterCollections: beforeCollections,
      };
    }
    if (!resume) {
      throw new Error(`Journal migration index đang ở trạng thái ${prior.status || 'không xác định'}; chỉ tiếp tục bằng quy trình --resume đã xác minh.`);
    }
    // A completed older run can lack an index required by the current build.
    // The explicit attempt-bound resume preserves its original history.
    if (!['applying', 'failed', 'completed'].includes(prior.status)) {
      throw new Error(`Journal migration index ở trạng thái ${prior.status || 'không xác định'} và không thể tự động resume.`);
    }
    const priorAttemptId = releaseIndexJournalAttemptId(prior);
    if (!expectedAttemptId || expectedAttemptId !== priorAttemptId) {
      throw new Error('RELEASE_EXPECTED_INDEX_ATTEMPT_ID không khớp attemptId hiện tại; dừng để tránh resume nhầm tiến trình.');
    }
    const priorAttemptFilter = prior.attemptId
      ? { attemptId: prior.attemptId }
      : { attemptId: { $exists: false } };
    const resumedAt = new Date();
    const resumeResult = await journal.updateOne(
      {
        _id: RELEASE_INDEX_MIGRATION_ID,
        status: prior.status,
        ...priorAttemptFilter,
      },
      {
        $set: {
          status: 'applying',
          attemptId: activeAttemptId,
          backupReference,
          appliedBy,
          resumedAt,
        },
        $inc: { resumeCount: 1 },
        $push: {
          resumeHistory: {
            previousAttemptId: priorAttemptId,
            previousStatus: prior.status,
            ...(prior.status === 'completed' && {
              previousAppliedAt: prior.appliedAt,
              previousAppliedBy: prior.appliedBy,
              previousBackupReference: prior.backupReference,
              previousCreated: prior.created || [],
              previousCreatedCollections: prior.createdCollections || [],
            }),
            resumedAt,
            resumedBy: appliedBy,
          },
        },
        $unset: { failedAt: '' },
      },
    );
    if (resumeResult.matchedCount !== 1) {
      throw new Error('Journal migration index đã thay đổi bởi tiến trình khác; dừng để tránh chạy đồng thời.');
    }
  } else {
    if (resume) {
      throw new Error('Không có journal migration index để resume; hãy chạy --apply lần đầu.');
    }
    try {
      await journal.insertOne({
        _id: RELEASE_INDEX_MIGRATION_ID,
        migrationId: RELEASE_INDEX_MIGRATION_ID,
        status: 'applying',
        attemptId: activeAttemptId,
        backupReference,
        appliedBy,
        resumeCount: 0,
        startedAt: new Date(),
      });
    } catch (error) {
      if (error?.code !== 11000) throw error;
      const concurrent = await journal.findOne({ _id: RELEASE_INDEX_MIGRATION_ID });
      const concurrentState = await inspectReleaseIndexes(db);
      const concurrentCollections = await inspectReleaseCollections(db);
      if (concurrent?.status === 'completed'
        && concurrentState.every((result) => result.exists)
        && concurrentCollections.every((result) => result.exists)) {
        return {
          alreadyApplied: true,
          before,
          after: concurrentState,
          beforeCollections,
          afterCollections: concurrentCollections,
        };
      }
      throw new Error('Một tiến trình migration index khác đã giữ journal; dừng để tránh chạy đồng thời.');
    }
  }

  const created = [];
  const createdCollections = [];
  try {
    for (const definition of REQUIRED_RELEASE_COLLECTIONS) {
      const current = (await inspectReleaseCollections(db)).find((result) => result.name === definition);
      if (!current.exists) {
        try {
          await db.createCollection(definition);
          createdCollections.push(definition);
        } catch (error) {
          // NamespaceExists is safe only if a concurrent actor created exactly
          // the required collection between inspection and DDL.
          if (error?.code !== 48) throw error;
        }
      }
    }
    for (const definition of REQUIRED_RELEASE_INDEXES) {
      const [current] = await inspectReleaseIndexes(db, [definition]);
      if (current.duplicateCount > 0) {
        throw new Error(`Dữ liệu thay đổi trong lúc migration; dừng trước index ${current.name}.`);
      }
      if (!current.exists) {
        await db.collection(definition.collection).createIndex(definition.key, definition.options);
        created.push(`${definition.collection}.${definition.options.name}`);
      }
    }

    const after = await inspectReleaseIndexes(db);
    const afterCollections = await inspectReleaseCollections(db);
    if (after.some((result) => !result.exists)) throw new Error('Không xác minh được đầy đủ index sau migration.');
    if (afterCollections.some((result) => !result.exists)) {
      throw new Error('Không xác minh được đầy đủ collection bắt buộc sau migration.');
    }
    const journalResult = await journal.updateOne(
      { _id: RELEASE_INDEX_MIGRATION_ID, status: 'applying', attemptId: activeAttemptId },
      {
        $set: {
          status: 'completed',
          appliedAt: new Date(),
          created,
          createdCollections,
        },
      },
    );
    if (journalResult.modifiedCount !== 1) {
      throw new Error('Không hoàn tất được journal migration index; dừng để kiểm tra thủ công.');
    }
    return {
      alreadyApplied: false,
      created,
      createdCollections,
      before,
      after,
      beforeCollections,
      afterCollections,
    };
  } catch (error) {
    await journal.updateOne(
      { _id: RELEASE_INDEX_MIGRATION_ID, status: 'applying', attemptId: activeAttemptId },
      { $set: { status: 'failed', failedAt: new Date() } },
    ).catch(() => undefined);
    throw error;
  }
}
