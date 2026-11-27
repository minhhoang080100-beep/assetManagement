import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ADMIN_MUTATION_GUARD_ID,
  REQUIRED_APPROVAL_SCOPES,
  activeAdminFilter,
  activeHcthFilter,
  activeProcurementApproverFilter,
  activeWorkflowApproverFilter,
  canApproveWorkflowScope,
  canApproveProcurement,
  removedWorkflowApprovalScopes,
  removesActiveDirector,
  removesActiveHcth,
  removesActiveAdmin,
  removesProcurementApprover,
  supportsRequiredTransactions,
  withAdminMutationGuard,
} from './adminMutationGuard.js';

function fakeConnection(topologyType, events = []) {
  return {
    getClient: () => ({ topology: { description: { type: topologyType } } }),
    db: {
      collection: () => ({
        updateOne: async (filter, update, options = {}) => {
          if (options.session) {
            events.push(['guard', filter, update]);
            return { matchedCount: 1 };
          }
          events.push(['ensure', filter, update]);
          return { matchedCount: 1, upsertedCount: 0 };
        },
      }),
    },
  };
}

test('active ADMIN removal detection covers demotion, lock and deletion intent', () => {
  const admin = { role: 'ADMIN', isActive: true };
  assert.equal(removesActiveAdmin(admin, { role: 'USER' }), true);
  assert.equal(removesActiveAdmin(admin, { isActive: false }), true);
  assert.equal(removesActiveAdmin(admin, { isActive: false, role: 'USER' }), true);
  assert.equal(removesActiveAdmin(admin, { fullName: 'New name' }), false);
  assert.equal(removesActiveAdmin({ role: 'ADMIN', isActive: false }, { role: 'USER' }), false);
  assert.equal(removesActiveAdmin({ role: 'USER', isActive: true }, { isActive: false }), false);
  assert.deepEqual(activeAdminFilter(), { role: 'ADMIN', isActive: { $ne: false } });
});

test('critical HCTH and workflow approver removals are detected with delegation dates', () => {
  const now = new Date('2026-11-23T03:00:00.000Z');
  const hcth = { role: 'HCTH', isActive: true };
  const director = { role: 'DIRECTOR', isActive: true };
  const deputy = {
    role: 'DEPUTY_DIRECTOR',
    isActive: true,
    approvalDelegation: {
      isActive: true,
      reference: '15/UQ-CNT',
      validFrom: new Date('2026-11-01T00:00:00.000Z'),
      validUntil: new Date('2026-11-30T23:59:59.999Z'),
      scopes: ['PROCUREMENT', 'REPAIR'],
    },
  };

  assert.equal(removesActiveHcth(hcth, { isActive: false }), true);
  assert.equal(removesActiveHcth(hcth, { role: 'USER' }), true);
  assert.equal(removesActiveHcth(hcth, { fullName: 'HCTH mới' }), false);
  assert.equal(canApproveProcurement(director, now), true);
  assert.equal(canApproveProcurement(deputy, now), true);
  assert.equal(removesActiveDirector(director, { role: deputy.role, approvalDelegation: deputy.approvalDelegation }), true);
  assert.equal(removesActiveDirector(director, { isActive: false }), true);
  assert.equal(removesActiveDirector(director, { fullName: 'Tên mới' }), false);
  assert.equal(removesActiveDirector({ ...director, isActive: false }, { isActive: true }), false);
  assert.equal(removesActiveDirector(deputy, { role: 'DIRECTOR' }), false);
  assert.equal(removesProcurementApprover(director, { role: 'USER' }, now), true);
  assert.equal(removesProcurementApprover(deputy, {
    approvalDelegation: { ...deputy.approvalDelegation, scopes: ['REPAIR'] },
  }, now), true);
  assert.equal(canApproveWorkflowScope(deputy, 'REPAIR', now), true);
  assert.deepEqual(
    removedWorkflowApprovalScopes(deputy, {
      approvalDelegation: { ...deputy.approvalDelegation, scopes: ['DISPOSAL'] },
    }, now),
    ['PROCUREMENT', 'REPAIR'],
  );
  assert.deepEqual(removedWorkflowApprovalScopes(director, { isActive: false }, now), REQUIRED_APPROVAL_SCOPES);
  assert.equal(removesProcurementApprover(deputy, { fullName: 'PTGĐ' }, now), false);
  assert.equal(canApproveProcurement({
    ...deputy,
    approvalDelegation: {
      ...deputy.approvalDelegation,
      validUntil: new Date('2026-11-22T23:59:59.999Z'),
    },
  }, now), false);
  const dateOnlyDelegation = {
    ...deputy,
    approvalDelegation: {
      ...deputy.approvalDelegation,
      validFrom: '2026-11-23',
      validUntil: '2026-11-23',
    },
  };
  assert.equal(
    canApproveWorkflowScope(dateOnlyDelegation, 'PROCUREMENT', new Date('2026-11-23T16:30:00.000Z')),
    true,
  );
  assert.equal(
    canApproveWorkflowScope(dateOnlyDelegation, 'PROCUREMENT', new Date('2026-11-23T17:00:00.000Z')),
    false,
  );

  assert.deepEqual(activeHcthFilter(), { role: 'HCTH', isActive: { $ne: false } });
  const filter = activeProcurementApproverFilter(now);
  assert.equal(filter.$or[0].role, 'DIRECTOR');
  assert.equal(filter.$or[1]['approvalDelegation.validFrom'].$lte, now);
  assert.equal(filter.$or[1]['approvalDelegation.validUntil'].$gte, now);
  assert.equal(activeWorkflowApproverFilter('MAINTENANCE', now).$or[1]['approvalDelegation.scopes'], 'MAINTENANCE');
  assert.throws(() => activeWorkflowApproverFilter('UNKNOWN', now), /không hợp lệ/i);
});

test('required transaction support accepts Atlas topologies but rejects standalone/no-primary', () => {
  assert.equal(supportsRequiredTransactions(fakeConnection('ReplicaSetWithPrimary')), true);
  assert.equal(supportsRequiredTransactions(fakeConnection('Sharded')), true);
  assert.equal(supportsRequiredTransactions(fakeConnection('LoadBalanced')), true);
  assert.equal(supportsRequiredTransactions(fakeConnection('Standalone')), false);
  assert.equal(supportsRequiredTransactions(fakeConnection('ReplicaSetNoPrimary')), false);
  assert.equal(supportsRequiredTransactions(fakeConnection('Unknown')), false);
});

test('unsupported topology fails closed before creating a guard or running work', async () => {
  let startedSession = false;
  let ranWork = false;
  await assert.rejects(
    withAdminMutationGuard(
      async () => { ranWork = true; },
      {
        connection: fakeConnection('Standalone'),
        startSession: async () => { startedSession = true; },
      },
    ),
    (error) => error.code === 'ADMIN_MUTATION_TRANSACTION_REQUIRED'
      && error.statusCode === 503
      && /Không có thay đổi nào/.test(error.message),
  );
  assert.equal(startedSession, false);
  assert.equal(ranWork, false);
});

test('guard document is written first and work receives the transaction session', async () => {
  const events = [];
  const session = {
    withTransaction: async (callback, options) => {
      events.push(['transaction', options]);
      return callback();
    },
    endSession: async () => { events.push(['end']); },
  };

  const result = await withAdminMutationGuard(
    async (receivedSession) => {
      assert.equal(receivedSession, session);
      events.push(['work']);
      return 'done';
    },
    {
      connection: fakeConnection('ReplicaSetWithPrimary', events),
      startSession: async () => session,
    },
  );

  assert.equal(result, 'done');
  assert.deepEqual(events.map(([event]) => event), ['ensure', 'transaction', 'guard', 'work', 'end']);
  assert.equal(events[0][1]._id, ADMIN_MUTATION_GUARD_ID);
  assert.equal(events[2][1]._id, ADMIN_MUTATION_GUARD_ID);
  assert.deepEqual(events[1][1].readConcern, { level: 'snapshot' });
  assert.deepEqual(events[1][1].writeConcern, { w: 'majority' });
});

test('work never runs when the singleton guard document disappeared', async () => {
  let ranWork = false;
  const connection = fakeConnection('ReplicaSetWithPrimary');
  connection.db.collection = () => ({
    updateOne: async (filter, update, options = {}) => (
      options.session ? { matchedCount: 0 } : { matchedCount: 1 }
    ),
  });
  const session = {
    withTransaction: async (callback) => callback(),
    endSession: async () => {},
  };

  await assert.rejects(
    withAdminMutationGuard(
      async () => { ranWork = true; },
      { connection, startSession: async () => session },
    ),
    (error) => error.code === 'ADMIN_MUTATION_GUARD_UNAVAILABLE' && error.statusCode === 503,
  );
  assert.equal(ranWork, false);
});
