import mongoose from 'mongoose';
import { APPROVAL_SCOPES, canUserApproveScope } from './delegation.js';

export const ADMIN_MUTATION_GUARD_COLLECTION = 'operationguards';
export const ADMIN_MUTATION_GUARD_ID = 'active-admin-invariant';
export const REQUIRED_APPROVAL_SCOPES = APPROVAL_SCOPES;

const TRANSACTION_TOPOLOGIES = new Set([
  'ReplicaSetWithPrimary',
  'Sharded',
  'LoadBalanced',
]);

export function activeAdminFilter() {
  return { role: 'ADMIN', isActive: { $ne: false } };
}

export function activeHcthFilter() {
  return { role: 'HCTH', isActive: { $ne: false } };
}

export function activeWorkflowApproverFilter(scope, at = new Date()) {
  if (!REQUIRED_APPROVAL_SCOPES.includes(scope)) {
    throw new Error(`Phạm vi phê duyệt không hợp lệ: ${scope}`);
  }
  return {
    isActive: { $ne: false },
    $or: [
      { role: 'DIRECTOR' },
      {
        role: 'DEPUTY_DIRECTOR',
        'approvalDelegation.isActive': true,
        'approvalDelegation.reference': { $type: 'string', $regex: /\S/ },
        'approvalDelegation.validFrom': { $type: 'date', $lte: at },
        'approvalDelegation.validUntil': { $type: 'date', $gte: at },
        'approvalDelegation.scopes': scope,
      },
    ],
  };
}

export function activeProcurementApproverFilter(at = new Date()) {
  return activeWorkflowApproverFilter('PROCUREMENT', at);
}

function isActive(user) {
  return Boolean(user) && user.isActive !== false;
}

function nextOperationalUser(user, changes = {}) {
  const role = changes.role ?? user?.role;
  const next = {
    role,
    isActive: changes.isActive ?? user?.isActive ?? true,
    approvalDelegation: changes.approvalDelegation ?? user?.approvalDelegation,
  };
  if (role !== 'DEPUTY_DIRECTOR') next.approvalDelegation = undefined;
  return next;
}

export function isActiveHcth(user) {
  return isActive(user) && user.role === 'HCTH';
}

export function removesActiveDirector(user, changes = {}) {
  const next = nextOperationalUser(user, changes);
  return isActive(user) && user.role === 'DIRECTOR' && (!isActive(next) || next.role !== 'DIRECTOR');
}

export function canApproveWorkflowScope(user, scope, at = new Date()) {
  return canUserApproveScope(user, scope, at);
}

export function canApproveProcurement(user, at = new Date()) {
  return canApproveWorkflowScope(user, 'PROCUREMENT', at);
}

export function removesActiveHcth(user, changes = {}) {
  return isActiveHcth(user) && !isActiveHcth(nextOperationalUser(user, changes));
}

export function removesProcurementApprover(user, changes = {}, at = new Date()) {
  return canApproveWorkflowScope(user, 'PROCUREMENT', at)
    && !canApproveWorkflowScope(nextOperationalUser(user, changes), 'PROCUREMENT', at);
}

export function removedWorkflowApprovalScopes(user, changes = {}, at = new Date()) {
  const next = nextOperationalUser(user, changes);
  return REQUIRED_APPROVAL_SCOPES.filter((scope) => (
    canApproveWorkflowScope(user, scope, at)
      && !canApproveWorkflowScope(next, scope, at)
  ));
}

export function removesActiveAdmin(user, changes = {}) {
  if (!user || user.role !== 'ADMIN' || user.isActive === false) return false;
  const nextRole = changes.role ?? user.role;
  const nextIsActive = changes.isActive ?? user.isActive ?? true;
  return nextRole !== 'ADMIN' || nextIsActive === false;
}

export function mongoTopologyType(connection = mongoose.connection) {
  return connection.getClient?.()?.topology?.description?.type || 'Unknown';
}

export function supportsRequiredTransactions(connection = mongoose.connection) {
  return TRANSACTION_TOPOLOGIES.has(mongoTopologyType(connection));
}

function transactionRequiredError(topologyType, cause) {
  const topologyDetail = process.env.NODE_ENV === 'production'
    ? ''
    : ` Topology hiện tại: ${topologyType}.`;
  const error = new Error(
    'Thao tác quản trị ADMIN yêu cầu MongoDB Atlas/replica set có primary hỗ trợ transaction. '
    + `Không có thay đổi nào được thực hiện.${topologyDetail}`,
  );
  error.name = 'AdminMutationTransactionRequiredError';
  error.code = 'ADMIN_MUTATION_TRANSACTION_REQUIRED';
  error.statusCode = 503;
  error.expose = true;
  error.topologyType = topologyType;
  if (cause) error.cause = cause;
  return error;
}

function guardUnavailableError() {
  const error = new Error(
    'Không thể khóa tuần tự thao tác quản trị ADMIN. Không có thay đổi nào được thực hiện.',
  );
  error.name = 'AdminMutationGuardUnavailableError';
  error.code = 'ADMIN_MUTATION_GUARD_UNAVAILABLE';
  error.statusCode = 503;
  error.expose = true;
  return error;
}

function isUnsupportedTransactionError(error) {
  if (!error) return false;
  if (error.code === 20 || error.codeName === 'IllegalOperation') return true;
  if (/transaction numbers are only allowed|does not support transactions/i.test(error.message || '')) {
    return true;
  }
  return isUnsupportedTransactionError(error.cause);
}

async function ensureGuardDocument(collection) {
  try {
    await collection.updateOne(
      { _id: ADMIN_MUTATION_GUARD_ID },
      {
        $setOnInsert: {
          revision: 0,
          purpose: 'Serializes mutations that can remove an active ADMIN, HCTH or required workflow approver',
          createdAt: new Date(),
        },
      },
      { upsert: true },
    );
  } catch (error) {
    // Concurrent first use can race on the built-in unique _id index. The
    // winner has created the same singleton document, so the transaction can
    // safely continue and will verify that it still exists before any work.
    if (error?.code !== 11000) throw error;
  }
}

/**
 * Run a user-management mutation behind one singleton write lock.
 *
 * The guard write is deliberately the first operation in the transaction.
 * Concurrent mutations therefore conflict on the same document; the MongoDB
 * driver retries the losing transaction and its callback recounts critical
 * operational roles from the new snapshot. Unsupported topologies fail closed
 * and never run `work`.
 */
export async function withAdminMutationGuard(work, {
  connection = mongoose.connection,
  startSession = () => mongoose.startSession(),
} = {}) {
  if (typeof work !== 'function') throw new TypeError('work must be a function');

  const topologyType = mongoTopologyType(connection);
  if (!supportsRequiredTransactions(connection)) {
    throw transactionRequiredError(topologyType);
  }
  if (!connection.db) throw transactionRequiredError(topologyType);

  const collection = connection.db.collection(ADMIN_MUTATION_GUARD_COLLECTION);
  await ensureGuardDocument(collection);

  let session;
  try {
    session = await startSession();
    let result;
    await session.withTransaction(async () => {
      const guardResult = await collection.updateOne(
        { _id: ADMIN_MUTATION_GUARD_ID },
        {
          $inc: { revision: 1 },
          $set: { updatedAt: new Date() },
        },
        { session },
      );
      if (guardResult.matchedCount !== 1) throw guardUnavailableError();
      result = await work(session);
      return result;
    }, {
      readConcern: { level: 'snapshot' },
      writeConcern: { w: 'majority' },
      readPreference: 'primary',
    });
    return result;
  } catch (error) {
    if (isUnsupportedTransactionError(error)) {
      throw transactionRequiredError(topologyType, error);
    }
    throw error;
  } finally {
    if (session) await session.endSession();
  }
}

