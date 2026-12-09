import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';
import { providerCutoverSettings, checkIndexAttempt, runCutover } from '../run-equipment-code-cutover.js';
import { buildIsolatedE2eMongoTarget, inspectMongoTarget, mongoTargetFingerprint } from './databaseSafety.js';
import { equipmentCodeReceiptId, readEquipmentCodePlan } from './equipmentCodeMigration.js';
import { RELEASE_INDEX_MIGRATION_ID } from './releaseIndexes.js';

const commit = 'a'.repeat(40);
const uri = 'mongodb://127.0.0.1:27017/asset-management';
const approval = {
  target: mongoTargetFingerprint(uri), commit, digest: 'b'.repeat(64),
  'index-attempt': 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', backup: 'local-backup-qr', actor: 'hcth-release',
};
const argvOf = input => Object.entries(input).flatMap(([name, value]) => ['--' + name, value]);
const env = {
  RENDER: 'true', RENDER_SERVICE_ID: 'srv-dc78a7rrjlhs7396v0p0', RENDER_GIT_COMMIT: commit,
  NODE_ENV: 'production', RELEASE_MAINTENANCE_MODE: 'true', RELEASE_ADMIN_PILOT: 'false', MONGODB_URI: uri,
};

test('Render cutover binds a unique approval to its service, commit, maintenance gate and target', () => {
  assert.equal(providerCutoverSettings(argvOf(approval), env).commit, commit);
  for (const [key, value] of [
    ['RENDER', 'false'], ['RENDER_SERVICE_ID', 'some-other-service'], ['NODE_ENV', 'test'],
    ['RELEASE_MAINTENANCE_MODE', 'false'], ['RELEASE_ADMIN_PILOT', 'true'], ['RENDER_GIT_COMMIT', 'f'.repeat(40)],
    ['MONGODB_URI', 'mongodb://127.0.0.1:27018/asset-management'],
  ]) assert.throws(() => providerCutoverSettings(argvOf(approval), { ...env, [key]: value }));
  assert.throws(() => providerCutoverSettings([...argvOf(approval), '--target', approval.target], env));
  assert.throws(() => providerCutoverSettings(argvOf({ ...approval, digest: 'abc' }), env));
});

test('index journal retries require the same preceding attempt and backup', () => {
  const completed = { status: 'completed', attemptId: approval['index-attempt'] };
  checkIndexAttempt(completed, approval);
  const restarted = { ...completed, attemptId: 'another-id', appliedBy: approval.actor, backupReference: approval.backup,
    resumeHistory: [{ previousAttemptId: approval['index-attempt'] }] };
  checkIndexAttempt(restarted, approval);
  for (const invalid of [null, { ...completed, status: 'applying' }, { ...restarted, backupReference: 'another-backup' },
    { ...restarted, appliedBy: 'another-actor' }, { ...restarted, resumeHistory: [] }]) {
    assert.throws(() => checkIndexAttempt(invalid, approval));
  }
});

test('provider cutover rejects drift before DDL, migrates once and verifies the stored mapping after restart', {
  skip: !process.env.TEST_MONGODB_URI || !inspectMongoTarget(process.env.TEST_MONGODB_URI).isLocal,
}, async () => {
  const { uri: testUri, dbName } = buildIsolatedE2eMongoTarget({ testUri: process.env.TEST_MONGODB_URI });
  const client = new mongoose.mongo.MongoClient(testUri);
  let owns = false;
  try {
    await client.connect();
    const db = client.db(dbName);
    assert.equal(await db.listCollections().hasNext(), false);
    owns = true;
    const isolatedClient = { db: () => db, withSession: fn => client.withSession(fn) };
    await db.collection('release_migrations').insertOne({ _id: RELEASE_INDEX_MIGRATION_ID,
      status: 'completed', attemptId: approval['index-attempt'] });
    await db.collection('equipment').insertOne({ code: 'old-computer', department: 'Cửa Lò - Phòng Kỹ thuật' });
    const plan = await readEquipmentCodePlan(db);
    const current = { ...approval, digest: plan.digest };
    let gates = 0;
    const allow = async () => { gates++; };
    await assert.rejects(runCutover(isolatedClient, approval, allow), /bảng đã duyệt/);
    await assert.rejects(runCutover(isolatedClient, current, async () => { throw Error('gate open'); }), /gate open/);
    assert.equal(await db.listCollections({ name: 'equipmentdepartments' }).hasNext(), false);
    const applied = await runCutover(isolatedClient, current, allow);
    assert.equal(applied.applied, 1);
    assert.equal(gates, 1);
    const receiptId = equipmentCodeReceiptId(plan.digest);
    const receipt = await db.collection('release_migrations').findOne({ _id: receiptId });
    assert.equal(receipt.plan.entries[0].oldCode, 'old-computer');
    assert.equal(await db.collection('auditoutboxes').countDocuments(), 1);
    const repeated = await runCutover(isolatedClient, current, allow);
    assert.equal(repeated.alreadyApplied, true);
    assert.equal(repeated.verified, 1);
    assert.equal(await db.collection('auditoutboxes').countDocuments(), 1);
    assert.equal(gates, 1);
    await db.collection('release_migrations').updateOne({ _id: receiptId }, { $set: { 'plan.entries.0.oldCode': 'damaged' } });
    await assert.rejects(runCutover(isolatedClient, current, allow), /đã thay đổi/);
  } finally {
    try { if (owns) await client.db(dbName).dropDatabase(); } finally { await client.close(); }
  }
});
