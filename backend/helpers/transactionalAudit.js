import { randomUUID } from 'node:crypto';
import AuditOutbox from '../models/AuditOutbox.js';
import {
  getAuditReliabilityStatus,
  recordPreparedAuditReliably,
  replayPendingAudits,
} from './auditReliability.js';
import { withRequiredTransaction } from './transaction.js';

function requireText(value, field) {
  const normalized = String(value || '').trim();
  if (!normalized) throw new Error(`Audit event thiếu ${field}.`);
  return normalized;
}

export function buildTransactionalAuditEvent(
  { action, entity, entityId, user, details },
  { idFactory = randomUUID, clock = () => new Date() } = {},
) {
  const eventId = String(idFactory());
  if (!/^[0-9a-f-]{36}$/i.test(eventId)) throw new Error('Audit eventId không hợp lệ.');
  const createdAt = clock();
  if (!(createdAt instanceof Date) || Number.isNaN(createdAt.getTime())) {
    throw new Error('Audit createdAt không hợp lệ.');
  }
  return Object.freeze({
    eventId,
    action: requireText(action, 'action'),
    entity: requireText(entity, 'entity'),
    entityId: String(entityId || '').trim(),
    user: requireText(user, 'user'),
    details: String(details || '').trim(),
    createdAt: createdAt.toISOString(),
  });
}

function assertActiveTransaction(session) {
  if (!session || typeof session.inTransaction !== 'function' || !session.inTransaction()) {
    throw new Error('Audit outbox chỉ được ghi bên trong MongoDB transaction đang hoạt động.');
  }
}

export async function enqueueTransactionalAudit(
  session,
  input,
  {
    outboxModel = AuditOutbox,
    idFactory = randomUUID,
    clock = () => new Date(),
  } = {},
) {
  assertActiveTransaction(session);
  const event = buildTransactionalAuditEvent(input, { idFactory, clock });
  await outboxModel.create([{
    _id: event.eventId,
    ...event,
    createdAt: new Date(event.createdAt),
  }], { session });
  return event;
}

function serializeOutbox(document) {
  if (!document) return null;
  return {
    eventId: String(document.eventId || document._id),
    action: String(document.action || ''),
    entity: String(document.entity || ''),
    entityId: String(document.entityId || ''),
    user: String(document.user || ''),
    details: String(document.details || ''),
    createdAt: new Date(document.createdAt).toISOString(),
  };
}

// A request normally publishes its own committed outbox row, while the
// background drain may discover that same row at the same time. Keep the
// complete publish/delete sequence single-flight per model and event so both
// callers await one durable publication instead of briefly creating a second
// spool entry for an event that has already been acknowledged.
const publishFlightsByModel = new WeakMap();

function getPublishFlights(outboxModel) {
  let flights = publishFlightsByModel.get(outboxModel);
  if (!flights) {
    flights = new Map();
    publishFlightsByModel.set(outboxModel, flights);
  }
  return flights;
}

export function publishTransactionalAudit(
  eventId,
  {
    outboxModel = AuditOutbox,
    recordPrepared = recordPreparedAuditReliably,
  } = {},
) {
  const normalizedEventId = String(eventId);
  const flights = getPublishFlights(outboxModel);
  const existing = flights.get(normalizedEventId);
  if (existing) return existing;

  const flight = (async () => {
    const document = await outboxModel.findById(eventId).lean().exec();
    if (!document) {
      return Object.freeze({ published: false, missing: true, eventId: normalizedEventId });
    }
    const event = serializeOutbox(document);

    // recordPrepared first creates/fsyncs the spool file, then upserts AuditLog.
    // Only after one of those durable copies exists may the transactional outbox
    // row be removed.
    const result = await recordPrepared(event);
    await outboxModel.deleteOne({ _id: event.eventId });
    return Object.freeze({ published: true, missing: false, eventId: event.eventId, ...result });
  })();

  flights.set(normalizedEventId, flight);
  const clearFlight = () => {
    if (flights.get(normalizedEventId) === flight) flights.delete(normalizedEventId);
  };
  // Use then(success, failure), rather than an ignored finally() promise, so a
  // failed publication cannot create an unhandled rejection during cleanup.
  void flight.then(clearFlight, clearFlight);
  return flight;
}

export async function drainTransactionalAuditOutbox({
  limit = 500,
  outboxModel = AuditOutbox,
  recordPrepared = recordPreparedAuditReliably,
} = {}) {
  const boundedLimit = Math.max(1, Math.min(Number(limit) || 500, 5000));
  const documents = await outboxModel.find({})
    .sort({ createdAt: 1, _id: 1 })
    .limit(boundedLimit)
    .lean()
    .exec();
  let published = 0;
  for (const document of documents) {
    const result = await publishTransactionalAudit(document._id, { outboxModel, recordPrepared });
    if (result.published) published += 1;
  }
  const remaining = await outboxModel.countDocuments({});
  return Object.freeze({ published, remaining });
}

export const countTransactionalAuditOutbox = (outboxModel = AuditOutbox) => (
  outboxModel.countDocuments({})
);

export async function assertTransactionalAuditOutboxCollection(nativeDb) {
  if (!nativeDb) throw new Error('MongoDB chưa sẵn sàng để kiểm tra audit outbox.');
  const collections = await nativeDb
    .listCollections({ name: 'auditoutboxes' }, { nameOnly: true })
    .toArray();
  if (!collections.some((entry) => entry.name === 'auditoutboxes')) {
    throw Object.assign(
      new Error('Thiếu collection auditoutboxes; phải chạy release migration trước khi mở ghi.'),
      { code: 'AUDIT_OUTBOX_COLLECTION_MISSING' },
    );
  }
  return nativeDb.collection('auditoutboxes').countDocuments({});
}

/**
 * Resolve recoverable audit work before reporting the subsystem unavailable.
 * Both readiness and the unsafe-write gate use this sequence so a normal
 * request/background publisher overlap cannot create a transient 503 window.
 */
export async function reconcileTransactionalAuditReadiness({
  nativeDb,
  allowUninitialized = false,
  drainOutbox = () => drainTransactionalAuditOutbox(),
  getAuditStatus = getAuditReliabilityStatus,
  replayPending = replayPendingAudits,
} = {}) {
  let pendingOutbox = await assertTransactionalAuditOutboxCollection(nativeDb);
  if (pendingOutbox > 0) {
    await drainOutbox();
    pendingOutbox = await assertTransactionalAuditOutboxCollection(nativeDb);
  }

  let audit = getAuditStatus();
  if (pendingOutbox === 0 && audit.initialized && !audit.ready) {
    await replayPending();
    pendingOutbox = await assertTransactionalAuditOutboxCollection(nativeDb);
    audit = getAuditStatus();
  }

  return Object.freeze({
    ready: pendingOutbox === 0 && (audit.ready || (allowUninitialized && !audit.initialized)),
    pendingOutbox,
    audit,
  });
}

/**
 * `work` receives `{ session, audit }` and must enqueue at least one audit
 * event. Business writes and outbox rows commit in the same transaction. After
 * commit, each row is converted to the existing fsync-backed spool/AuditLog.
 */
export async function withTransactionalAudit(
  work,
  {
    runTransaction = withRequiredTransaction,
    outboxModel = AuditOutbox,
    recordPrepared = recordPreparedAuditReliably,
    idFactory = randomUUID,
    clock = () => new Date(),
  } = {},
) {
  let committedEventIds = [];
  const value = await runTransaction(async (session) => {
    // MongoDB may retry the transaction callback. Track audit events per
    // attempt so an event from an aborted attempt can never satisfy a later
    // retry that forgot to enqueue its own outbox row.
    const attemptEventIds = [];
    const audit = async (input) => {
      const event = await enqueueTransactionalAudit(session, input, {
        outboxModel,
        idFactory,
        clock,
      });
      attemptEventIds.push(event.eventId);
      return event.eventId;
    };
    const result = await work({ session, audit });
    if (attemptEventIds.length === 0) {
      throw new Error('Thao tác có kiểm soát chưa ghi audit event; transaction bị hủy.');
    }
    committedEventIds = attemptEventIds;
    return result;
  });

  for (const eventId of committedEventIds) {
    try {
      await publishTransactionalAudit(eventId, { outboxModel, recordPrepared });
    } catch (error) {
      // The business write and outbox row are already committed atomically.
      // Keep the row for startup/retry drain; auditReliability also closes
      // readiness if its durable spool could not be written.
      console.error('Audit outbox chờ đồng bộ sau commit:', error?.message || error);
      break;
    }
  }
  return value;
}

export const transactionalAuditInternals = {
  assertActiveTransaction,
  serializeOutbox,
};
