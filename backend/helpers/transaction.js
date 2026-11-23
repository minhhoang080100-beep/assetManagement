import mongoose from 'mongoose';

const TRANSACTION_TOPOLOGIES = new Set([
  'ReplicaSetWithPrimary',
  'Sharded',
  'LoadBalanced',
]);

export const TRANSACTION_OPTIONS = Object.freeze({
  readConcern: Object.freeze({ level: 'snapshot' }),
  writeConcern: Object.freeze({ w: 'majority' }),
  readPreference: 'primary',
});

export function getTransactionTopologyType(connection = mongoose.connection) {
  return connection.getClient?.()?.topology?.description?.type || 'Unknown';
}

export function supportsTransactions(connection = mongoose.connection) {
  const topologyType = getTransactionTopologyType(connection);
  return TRANSACTION_TOPOLOGIES.has(topologyType);
}

export function assertProductionTransactionSupport(production, connection = mongoose.connection) {
  if (!production || supportsTransactions(connection)) return;
  throw new Error(
    'Production yêu cầu MongoDB Atlas/replica set có primary hỗ trợ transaction; server chưa được khởi động.',
  );
}

/**
 * Atlas/replica sets get a real multi-document transaction. A developer using
 * the documented standalone localhost Mongo still gets the guarded workflow
 * instead of a runtime error; unique keys and conditional updates remain in
 * effect, but that fallback cannot promise cross-collection atomicity.
 */
export async function withBestEffortTransaction(work) {
  const session = await mongoose.startSession();
  try {
    if (supportsTransactions()) {
      let value;
      await session.withTransaction(async () => {
        value = await work(session);
      }, TRANSACTION_OPTIONS);
      return value;
    }
    return await work(session);
  } finally {
    await session.endSession();
  }
}

/**
 * Use for mutations whose audit trail must be committed atomically with the
 * business write. Unlike the development fallback above, this helper always
 * fails closed when the current topology cannot provide a real transaction.
 */
export async function withRequiredTransaction(work) {
  if (!supportsTransactions()) {
    throw new Error('Thao tác có kiểm soát yêu cầu MongoDB transaction; không được phép chạy ở chế độ standalone.');
  }
  const session = await mongoose.startSession();
  try {
    let value;
    await session.withTransaction(async () => {
      value = await work(session);
    }, TRANSACTION_OPTIONS);
    return value;
  } finally {
    await session.endSession();
  }
}
