import mongoose from 'mongoose';

const TRANSACTION_TOPOLOGIES = new Set([
  'ReplicaSetWithPrimary',
  'ReplicaSetNoPrimary',
  'Sharded',
  'LoadBalanced',
]);

export function supportsTransactions() {
  const topologyType = mongoose.connection.getClient?.()?.topology?.description?.type;
  return TRANSACTION_TOPOLOGIES.has(topologyType);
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
      });
      return value;
    }
    return await work(session);
  } finally {
    await session.endSession();
  }
}
