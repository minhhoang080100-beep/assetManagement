import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { AuditReliabilityManager } from './auditReliability.js';
import {
  assertTransactionalAuditOutboxCollection,
  buildTransactionalAuditEvent,
  drainTransactionalAuditOutbox,
  enqueueTransactionalAudit,
  publishTransactionalAudit,
  reconcileTransactionalAuditReadiness,
  withTransactionalAudit,
} from './transactionalAudit.js';

const EVENT_ID = '33333333-3333-4333-8333-333333333333';
const NEXT_EVENT_ID = '44444444-4444-4444-8444-444444444444';
const NOW = new Date('2026-11-23T08:00:00.000Z');
const input = {
  action: 'CẬP NHẬT',
  entity: 'Thiết bị',
  entityId: 'TS-001',
  user: 'tester',
  details: 'Transactional audit',
};

function fakeOutboxModel() {
  const rows = new Map();
  return {
    rows,
    async create(documents, { session }) {
      assert.equal(session.inTransaction(), true);
      for (const document of documents) rows.set(document._id, { ...document });
      return documents;
    },
    findById(id) {
      return { lean: () => ({ exec: async () => rows.get(id) || null }) };
    },
    async deleteOne({ _id }) {
      return { deletedCount: rows.delete(_id) ? 1 : 0 };
    },
    find() {
      let limit = 500;
      const chain = {
        sort: () => chain,
        limit(value) { limit = value; return chain; },
        lean: () => ({
          exec: async () => [...rows.values()]
            .sort((left, right) => new Date(left.createdAt) - new Date(right.createdAt))
            .slice(0, limit),
        }),
      };
      return chain;
    },
    async countDocuments() { return rows.size; },
  };
}

const activeSession = () => ({ inTransaction: () => true });

test('transactional event has a stable UUID and ISO timestamp', () => {
  const event = buildTransactionalAuditEvent(input, {
    idFactory: () => EVENT_ID,
    clock: () => NOW,
  });
  assert.deepEqual(event, {
    eventId: EVENT_ID,
    ...input,
    createdAt: NOW.toISOString(),
  });
});

test('outbox enqueue fails closed outside an active transaction', async () => {
  await assert.rejects(
    enqueueTransactionalAudit({ inTransaction: () => false }, input, {
      outboxModel: fakeOutboxModel(),
      idFactory: () => EVENT_ID,
      clock: () => NOW,
    }),
    /chỉ được ghi bên trong MongoDB transaction/,
  );
});

test('startup fails closed until the migrated outbox collection exists', async () => {
  const nativeDb = (exists, pending = 0) => ({
    listCollections: () => ({
      toArray: async () => (exists ? [{ name: 'auditoutboxes' }] : []),
    }),
    collection: () => ({ countDocuments: async () => pending }),
  });
  await assert.rejects(
    assertTransactionalAuditOutboxCollection(nativeDb(false)),
    /phải chạy release migration/,
  );
  assert.equal(await assertTransactionalAuditOutboxCollection(nativeDb(true, 2)), 2);
});

test('business result and outbox commit before durable publication', async () => {
  const outboxModel = fakeOutboxModel();
  const order = [];
  const result = await withTransactionalAudit(async ({ audit }) => {
    order.push('business');
    await audit(input);
    order.push('outbox');
    return { ok: true };
  }, {
    runTransaction: async (work) => {
      const value = await work(activeSession());
      order.push('commit');
      return value;
    },
    outboxModel,
    recordPrepared: async (event) => {
      order.push('publish');
      assert.equal(event.eventId, EVENT_ID);
      return { persisted: true, queued: false, eventId: event.eventId };
    },
    idFactory: () => EVENT_ID,
    clock: () => NOW,
  });

  assert.deepEqual(result, { ok: true });
  assert.deepEqual(order, ['business', 'outbox', 'commit', 'publish']);
  assert.equal(outboxModel.rows.size, 0);
});

test('controlled transaction rolls back when caller forgets its audit event', async () => {
  await assert.rejects(
    withTransactionalAudit(async () => 'unsafe', {
      runTransaction: (work) => work(activeSession()),
      outboxModel: fakeOutboxModel(),
    }),
    /chưa ghi audit event/,
  );
});

test('each driver retry attempt must enqueue its own audit event', async () => {
  const outboxModel = fakeOutboxModel();
  let callbackCount = 0;
  const runTransaction = async (callback) => {
    callbackCount += 1;
    await callback(activeSession());
    callbackCount += 1;
    return callback(activeSession());
  };

  await assert.rejects(
    withTransactionalAudit(async ({ audit }) => {
      if (callbackCount === 1) await audit(input);
      return 'business-result';
    }, {
      runTransaction,
      outboxModel,
      recordPrepared: async () => ({ persisted: true }),
      idFactory: () => EVENT_ID,
    }),
    /chưa ghi audit event/,
  );
});

test('publication failure leaves committed outbox for retry drain', async () => {
  const outboxModel = fakeOutboxModel();
  const originalConsoleError = console.error;
  console.error = () => undefined;
  try {
    const value = await withTransactionalAudit(async ({ audit }) => {
      await audit(input);
      return 'committed';
    }, {
      runTransaction: (work) => work(activeSession()),
      outboxModel,
      recordPrepared: async () => { throw new Error('spool unavailable'); },
      idFactory: () => EVENT_ID,
      clock: () => NOW,
    });
    assert.equal(value, 'committed');
    assert.equal(outboxModel.rows.has(EVENT_ID), true);

    const recovered = [];
    const drained = await drainTransactionalAuditOutbox({
      outboxModel,
      recordPrepared: async (event) => {
        recovered.push(event.eventId);
        return { persisted: true, queued: false, eventId: event.eventId };
      },
    });
    assert.deepEqual(recovered, [EVENT_ID]);
    assert.deepEqual(drained, { published: 1, remaining: 0 });
  } finally {
    console.error = originalConsoleError;
  }
});

test('MongoDB publisher retains the outbox across write and acknowledgement failures until recovery', async () => {
  const outboxModel = fakeOutboxModel();
  const logs = new Map();
  let failure = 'unavailable';
  const persistEvent = async (event) => {
    if (failure === 'unavailable') throw new Error('database unavailable');
    if (!logs.has(event.eventId)) logs.set(event.eventId, event);
    if (failure === 'lost acknowledgement') throw new Error(failure);
  };
  const beforeRestart = new AuditReliabilityManager({ persistEvent });
  await beforeRestart.initialize({ storage: 'mongodb' });
  await enqueueTransactionalAudit(activeSession(), input, { outboxModel, idFactory: () => EVENT_ID, clock: () => NOW });
  const publishOptions = { outboxModel, recordPrepared: (event) => beforeRestart.recordPrepared(event) };

  await assert.rejects(publishTransactionalAudit(EVENT_ID, publishOptions), /unavailable/);
  assert.equal(outboxModel.rows.size, 1);
  assert.equal(logs.size, 0);
  failure = 'lost acknowledgement';
  await assert.rejects(drainTransactionalAuditOutbox(publishOptions), /lost acknowledgement/);
  assert.equal(outboxModel.rows.size, 1);
  assert.equal(logs.size, 1);
  await beforeRestart.shutdown();

  failure = null;
  const afterRestart = new AuditReliabilityManager({ persistEvent });
  await afterRestart.initialize({ storage: 'mongodb' });
  const result = await drainTransactionalAuditOutbox({ outboxModel, recordPrepared: (event) => afterRestart.recordPrepared(event) });
  assert.deepEqual(result, { published: 1, remaining: 0 });
  assert.deepEqual([...logs.values()], [{ eventId: EVENT_ID, ...input, createdAt: NOW.toISOString() }]);
  await afterRestart.shutdown();
});

test('multiple outbox events drain oldest first', async () => {
  const outboxModel = fakeOutboxModel();
  await enqueueTransactionalAudit(activeSession(), input, {
    outboxModel,
    idFactory: () => NEXT_EVENT_ID,
    clock: () => new Date(NOW.getTime() + 1000),
  });
  await enqueueTransactionalAudit(activeSession(), input, {
    outboxModel,
    idFactory: () => EVENT_ID,
    clock: () => NOW,
  });
  const published = [];
  const result = await drainTransactionalAuditOutbox({
    outboxModel,
    recordPrepared: async (event) => {
      published.push(event.eventId);
      return { persisted: true, queued: false, eventId: event.eventId };
    },
  });
  assert.deepEqual(published, [EVENT_ID, NEXT_EVENT_ID]);
  assert.deepEqual(result, { published: 2, remaining: 0 });
});

test('request publish and background drain share one durable publication', async () => {
  const outboxModel = fakeOutboxModel();
  await enqueueTransactionalAudit(activeSession(), input, {
    outboxModel,
    idFactory: () => EVENT_ID,
    clock: () => NOW,
  });

  let releasePublication;
  const publicationReleased = new Promise((resolve) => { releasePublication = resolve; });
  let markPublicationStarted;
  const publicationStarted = new Promise((resolve) => { markPublicationStarted = resolve; });
  let publicationCount = 0;
  const recordPrepared = async (event) => {
    publicationCount += 1;
    markPublicationStarted();
    await publicationReleased;
    return { persisted: true, queued: false, eventId: event.eventId };
  };

  const requestPublish = publishTransactionalAudit(EVENT_ID, { outboxModel, recordPrepared });
  await publicationStarted;
  const backgroundDrain = drainTransactionalAuditOutbox({ outboxModel, recordPrepared });
  releasePublication();

  const [published, drained] = await Promise.all([requestPublish, backgroundDrain]);
  assert.equal(published.published, true);
  assert.equal(publicationCount, 1);
  assert.deepEqual(drained, { published: 1, remaining: 0 });
  assert.equal(outboxModel.rows.size, 0);
});

test('readiness drains recoverable outbox work before failing closed', async () => {
  let pendingOutbox = 1;
  let drainCount = 0;
  const nativeDb = {
    listCollections: () => ({ toArray: async () => [{ name: 'auditoutboxes' }] }),
    collection: () => ({ countDocuments: async () => pendingOutbox }),
  };

  const state = await reconcileTransactionalAuditReadiness({
    nativeDb,
    drainOutbox: async () => {
      drainCount += 1;
      pendingOutbox = 0;
    },
    getAuditStatus: () => ({ initialized: true, ready: true, pendingCount: 0 }),
    replayPending: async () => assert.fail('ready audit must not replay'),
  });

  assert.equal(drainCount, 1);
  assert.equal(state.ready, true);
  assert.equal(state.pendingOutbox, 0);
});

test('readiness replays durable spool once and remains closed if unresolved', async () => {
  const nativeDb = {
    listCollections: () => ({ toArray: async () => [{ name: 'auditoutboxes' }] }),
    collection: () => ({ countDocuments: async () => 0 }),
  };
  let audit = { initialized: true, ready: false, pendingCount: 1 };
  let replayCount = 0;

  const recovered = await reconcileTransactionalAuditReadiness({
    nativeDb,
    getAuditStatus: () => audit,
    replayPending: async () => {
      replayCount += 1;
      audit = { initialized: true, ready: true, pendingCount: 0 };
    },
  });
  assert.equal(replayCount, 1);
  assert.equal(recovered.ready, true);

  audit = { initialized: true, ready: false, pendingCount: 1 };
  const unresolved = await reconcileTransactionalAuditReadiness({
    nativeDb,
    getAuditStatus: () => audit,
    replayPending: async () => { replayCount += 1; },
  });
  assert.equal(unresolved.ready, false);
  assert.equal(unresolved.audit.pendingCount, 1);
});

test('converted mutations no longer write audit after the business transaction', async () => {
  for (const relativePath of [
    '../routes/procurementRoutes.js',
    '../routes/procurementNoticeRoutes.js',
    '../routes/procurementPlanRoutes.js',
    '../routes/authRoutes.js',
    '../routes/userRoutes.js',
    '../routes/equipmentRoutes.js',
    '../routes/repairRoutes.js',
    '../routes/maintenanceRoutes.js',
    '../routes/inventoryRoutes.js',
  ]) {
    const source = await fs.readFile(new URL(relativePath, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /logAudit\s*\(/, `${relativePath} must not use post-commit logAudit`);
    assert.match(source, /withTransactionalAudit\s*\(/);
    assert.match(source, /await\s+audit\s*\(\s*\{/);
  }
});
