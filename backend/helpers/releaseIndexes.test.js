import test from 'node:test';
import assert from 'node:assert/strict';
import {
  REQUIRED_RELEASE_COLLECTIONS,
  REQUIRED_RELEASE_INDEXES,
  applyReleaseIndexes,
  indexMatches,
  inspectReleaseCollections,
  inspectReleaseIndexes,
  releaseIndexConfirmation,
  releaseIndexResumeConfirmation,
} from './releaseIndexes.js';

test('release index matcher requires keys and safety options to match exactly', () => {
  const expected = REQUIRED_RELEASE_INDEXES.find((item) => item.collection === 'disposalrequests');
  assert.equal(indexMatches({ key: { activeEquipmentId: 1 }, unique: true, sparse: true }, expected), true);
  assert.equal(indexMatches({ key: { activeEquipmentId: 1 }, unique: true }, expected), false);
  assert.equal(indexMatches({ key: { activeEquipmentId: 1 }, unique: false, sparse: true }, expected), false);
  assert.equal(indexMatches({ name: 'equivalent_name', key: { activeEquipmentId: 1 }, unique: true, sparse: true }, expected), true);
});

test('release index confirmation is bound to database and migration id', () => {
  assert.match(
    releaseIndexConfirmation('asset-management'),
    /^APPLY_INDEXES:asset-management:2026-11-23-required-unique-indexes-v1$/,
  );
  assert.match(
    releaseIndexResumeConfirmation('asset-management'),
    /^RESUME_INDEXES:asset-management:2026-11-23-required-unique-indexes-v1$/,
  );
});

test('release requires the three original identity indexes and the ordered import key', () => {
  for (const [collection, field] of [['users', 'username'], ['equipment', 'code'], ['repairrequests', 'reqCode']]) {
    const index = REQUIRED_RELEASE_INDEXES.find((entry) => entry.collection === collection && entry.key[field] === 1);
    assert.ok(index);
    assert.deepEqual(index.options, { unique: true, name: `${field}_1` });
  }
  const imported = REQUIRED_RELEASE_INDEXES.find((entry) => entry.options.name === 'unique_procurement_import_unit');
  assert.equal(indexMatches({ ...imported.options, key: Object.fromEntries(Object.entries(imported.key).reverse()) }, imported), false);
});

const createIndexMigrationDb = (initialJournal) => {
  let journalEntry = initialJournal ? { ...initialJournal } : null;
  const collectionNames = new Set(REQUIRED_RELEASE_INDEXES.map((definition) => definition.collection));
  const indexesByCollection = new Map(
    REQUIRED_RELEASE_INDEXES.map((definition) => [definition.collection, []]),
  );
  const matchesJournal = (query) => Object.entries(query).every(([key, expected]) => {
    if (key === '_id') return journalEntry?._id === expected;
    if (expected && typeof expected === 'object' && '$exists' in expected) {
      return Object.hasOwn(journalEntry || {}, key) === expected.$exists;
    }
    return journalEntry?.[key] === expected;
  });
  const applyUpdate = (update) => {
    Object.assign(journalEntry, update.$set || {});
    for (const [key, value] of Object.entries(update.$inc || {})) {
      journalEntry[key] = Number(journalEntry[key] || 0) + value;
    }
    for (const [key, value] of Object.entries(update.$push || {})) {
      journalEntry[key] = [...(journalEntry[key] || []), value];
    }
    for (const key of Object.keys(update.$unset || {})) delete journalEntry[key];
  };
  const journalCollection = {
    findOne: async () => (journalEntry ? { ...journalEntry } : null),
    insertOne: async (document) => {
      if (journalEntry) {
        const duplicate = new Error('duplicate');
        duplicate.code = 11000;
        throw duplicate;
      }
      journalEntry = { ...document };
      return { insertedId: document._id };
    },
    updateOne: async (query, update) => {
      if (!journalEntry || !matchesJournal(query)) return { matchedCount: 0, modifiedCount: 0 };
      applyUpdate(update);
      return { matchedCount: 1, modifiedCount: 1 };
    },
  };
  const db = {
    listCollections: () => ({
      toArray: async () => [...collectionNames].map((name) => ({ name })),
    }),
    createCollection: async (name) => {
      collectionNames.add(name);
      return { collectionName: name };
    },
    collection: (name) => {
      if (name === 'release_migrations') return journalCollection;
      return {
        listIndexes: () => ({ toArray: async () => indexesByCollection.get(name) || [] }),
        aggregate: () => ({ toArray: async () => [] }),
        createIndex: async (key, options) => {
          indexesByCollection.get(name).push({ key, ...options });
          return options.name;
        },
      };
    },
  };
  return { db, getJournal: () => journalEntry };
};

test('release index resume is attempt-bound, CAS-protected and idempotently completes missing indexes', async () => {
  const previousAttemptId = 'attempt-before-crash';
  const { db, getJournal } = createIndexMigrationDb({
    _id: '2026-11-23-required-unique-indexes-v1',
    migrationId: '2026-11-23-required-unique-indexes-v1',
    status: 'failed',
    attemptId: previousAttemptId,
    resumeCount: 0,
  });

  await assert.rejects(
    applyReleaseIndexes(db, {
      backupReference: 'snapshot-verified',
      appliedBy: 'release-operator',
      resume: true,
      expectedAttemptId: 'wrong-attempt',
    }),
    /RELEASE_EXPECTED_INDEX_ATTEMPT_ID/,
  );

  const result = await applyReleaseIndexes(db, {
    backupReference: 'snapshot-verified',
    appliedBy: 'release-operator',
    resume: true,
    expectedAttemptId: previousAttemptId,
  });
  assert.equal(result.alreadyApplied, false);
  assert.equal(result.created.length, REQUIRED_RELEASE_INDEXES.length);
  assert.deepEqual(result.createdCollections, REQUIRED_RELEASE_COLLECTIONS);
  assert.equal(getJournal().status, 'completed');
  assert.equal(getJournal().resumeCount, 1);
  assert.equal(getJournal().resumeHistory[0].previousAttemptId, previousAttemptId);
  assert.notEqual(getJournal().attemptId, previousAttemptId);
});

test('release migration pre-creates the transactional audit outbox collection', async () => {
  const { db } = createIndexMigrationDb();
  assert.deepEqual(await inspectReleaseCollections(db), REQUIRED_RELEASE_COLLECTIONS.map(name => ({ name, exists: false })));
});

test('repairing drift after an older completed migration preserves the original DDL evidence', async () => {
  const prior = {
    _id: '2026-11-23-required-unique-indexes-v1',
    status: 'completed', attemptId: 'first-run', appliedAt: new Date(), created: ['counters.key_1'],
    createdCollections: ['auditoutboxes'], appliedBy: 'operator-A', backupReference: 'snapshot-initial',
  };
  const { db, getJournal } = createIndexMigrationDb(prior);
  const options = { backupReference: 'snapshot-current', appliedBy: 'operator-B' };
  await assert.rejects(applyReleaseIndexes(db, options), /--resume/);
  await applyReleaseIndexes(db, { ...options, resume: true, expectedAttemptId: prior.attemptId });
  const history = getJournal().resumeHistory[0];
  assert.deepEqual(history.previousCreated, prior.created);
  assert.equal(history.previousBackupReference, prior.backupReference);
  assert.equal((await applyReleaseIndexes(db, options)).alreadyApplied, true);
});

test('release migration includes the idempotency index for durable audit replay', () => {
  const auditIndex = REQUIRED_RELEASE_INDEXES.find((item) => item.collection === 'auditlogs');
  assert.ok(auditIndex);
  assert.deepEqual(auditIndex.key, { eventId: 1 });
  assert.equal(auditIndex.options.unique, true);
  assert.equal(auditIndex.options.sparse, true);
  assert.equal(auditIndex.options.name, 'unique_audit_event_id');
});

test('release migration enforces the singleton key for sequential counters', () => {
  const counterIndex = REQUIRED_RELEASE_INDEXES.find((item) => item.collection === 'counters');
  assert.ok(counterIndex);
  assert.deepEqual(counterIndex.key, { key: 1 });
  assert.equal(counterIndex.options.unique, true);
});

test('duplicate preflight includes missing and explicit-null unique keys', async () => {
  const pipelines = new Map();
  const db = {
    listCollections: () => ({
      toArray: async () => REQUIRED_RELEASE_INDEXES.map((item) => ({ name: item.collection })),
    }),
    collection: (name) => ({
      listIndexes: () => ({ toArray: async () => [] }),
      aggregate: (pipeline) => {
        pipelines.set(name, pipeline);
        return { toArray: async () => [] };
      },
    }),
  };
  await inspectReleaseIndexes(db);

  assert.deepEqual(
    pipelines.get('counters')[0],
    { $group: { _id: { $ifNull: ['$key', null] }, count: { $sum: 1 } } },
  );
  assert.deepEqual(
    pipelines.get('procurementnotices')[0],
    { $group: { _id: { $ifNull: ['$targetYear', null] }, count: { $sum: 1 } } },
  );
  assert.deepEqual(
    pipelines.get('disposalrequests')[0],
    { $match: { activeEquipmentId: { $exists: true } } },
  );
  assert.deepEqual(
    pipelines.get('auditlogs')[0],
    { $match: { eventId: { $exists: true } } },
  );
});
