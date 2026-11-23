import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertProductionTransactionSupport,
  getTransactionTopologyType,
  supportsTransactions,
  TRANSACTION_OPTIONS,
} from './transaction.js';

function connection(type) {
  return {
    getClient: () => ({ topology: { description: { type } } }),
  };
}

test('only writable transaction topologies are accepted for workflows', () => {
  for (const type of ['ReplicaSetWithPrimary', 'Sharded', 'LoadBalanced']) {
    assert.equal(getTransactionTopologyType(connection(type)), type);
    assert.equal(supportsTransactions(connection(type)), true);
    assert.doesNotThrow(() => assertProductionTransactionSupport(true, connection(type)));
  }
  for (const type of ['Standalone', 'ReplicaSetNoPrimary', 'Unknown']) {
    assert.equal(supportsTransactions(connection(type)), false);
    assert.throws(
      () => assertProductionTransactionSupport(true, connection(type)),
      /Production yêu cầu MongoDB Atlas\/replica set có primary/,
    );
  }
});

test('development may use documented best-effort standalone fallback', () => {
  assert.doesNotThrow(() => assertProductionTransactionSupport(false, connection('Standalone')));
});

test('workflow transactions use snapshot reads and majority writes', () => {
  assert.deepEqual(TRANSACTION_OPTIONS, {
    readConcern: { level: 'snapshot' },
    writeConcern: { w: 'majority' },
    readPreference: 'primary',
  });
});
