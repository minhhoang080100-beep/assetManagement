import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { REQUIRED_RELEASE_COLLECTIONS, REQUIRED_RELEASE_INDEXES } from './releaseIndexes.js';
import {
  buildReleasePreflightReport,
  formatReleasePreflightReport,
  sanitizeReleaseCliError,
} from './releasePreflight.js';

const FINGERPRINT = 'a'.repeat(64);

function readyInput() {
  return {
    expectedTargetFingerprint: FINGERPRINT,
    generatedAt: new Date('2026-11-23T00:00:00.000Z'),
    auditReport: {
      meta: {
        mode: 'READ_ONLY_DRY_RUN',
        databaseName: 'asset-management',
        consistentSnapshot: true,
        transactionsSupported: true,
      },
      summary: { blockers: 0, warnings: 0, passed: 40 },
    },
    accountReport: {
      dryRun: true,
      targetFingerprint: FINGERPRINT,
      sourceFingerprint: 'b'.repeat(64),
      alreadyApplied: true,
      accountCount: 43,
      systemAdminReady: true,
      hcthReady: true,
      invalidPasswordVersionCount: 0,
      pendingPasswordChangeCount: 0,
    },
    indexReport: {
      dryRun: true,
      targetFingerprint: FINGERPRINT,
      collections: REQUIRED_RELEASE_COLLECTIONS.map(name => ({ name, exists: true })),
      indexes: REQUIRED_RELEASE_INDEXES.map(({ collection, options }) => ({
        collection, name: options.name, exists: true, duplicateCount: 0,
      })),
      journal: { status: 'completed' },
    },
  };
}

test('release preflight is ready only when data, accounts and indexes all pass', () => {
  const report = buildReleasePreflightReport(readyInput());
  assert.equal(report.ready, true);
  assert.deepEqual(report.checks.map((entry) => entry.status), ['PASS', 'PASS', 'PASS']);
  assert.equal(report.meta.coordinatedSnapshot, false);
  assert.match(formatReleasePreflightReport(report), /GO CANDIDATE/);
  assert.match(formatReleasePreflightReport(report), /không phải một snapshot chung/);
});

test('release preflight aggregates no-go state without business-record samples', () => {
  const input = readyInput();
  input.auditReport.summary.blockers = 2;
  input.accountReport.alreadyApplied = false;
  input.accountReport.invalidPasswordVersionCount = 3;
  input.accountReport.pendingPasswordChangeCount = 4;
  input.indexReport.collections[0].exists = false;
  const auditLogIndex = input.indexReport.indexes.find((row) => row.name === 'unique_audit_event_id');
  auditLogIndex.exists = false;
  auditLogIndex.duplicateCount = 2;
  input.indexReport.journal = null;

  const report = buildReleasePreflightReport(input);
  assert.equal(report.ready, false);
  assert.deepEqual(report.summary.missingCollections, ['auditoutboxes']);
  assert.deepEqual(report.summary.missingIndexes, ['auditlogs.unique_audit_event_id']);
  assert.deepEqual(report.summary.duplicateIndexGroups, [
    { index: 'auditlogs.unique_audit_event_id', count: 2 },
  ]);
  assert.match(formatReleasePreflightReport(report), /NO-GO/);
  assert.equal(JSON.stringify(report).includes('samples'), false);
});

test('release preflight fails closed when a required index row is absent', () => {
  const input = readyInput();
  input.indexReport.indexes = input.indexReport.indexes.filter(
    (entry) => entry.name !== 'unique_procurement_import_unit',
  );
  const report = buildReleasePreflightReport(input);
  assert.equal(report.ready, false);
  assert.deepEqual(report.summary.missingIndexes, ['equipment.unique_procurement_import_unit']);
});

test('release preflight rejects mixed targets and non-dry-run inputs', () => {
  const mixed = readyInput();
  mixed.indexReport.targetFingerprint = 'c'.repeat(64);
  assert.throws(() => buildReleasePreflightReport(mixed), /không cùng cluster\/database/);

  const unsafe = readyInput();
  unsafe.accountReport.dryRun = false;
  assert.throws(() => buildReleasePreflightReport(unsafe), /chỉ đọc/);
});

test('malformed or missing counts cannot turn incomplete evidence into a pass', () => {
  for (const invalidCount of [null, '', false, '0', undefined]) {
    const input = readyInput();
    input.auditReport.summary.blockers = invalidCount;
    assert.throws(() => buildReleasePreflightReport(input), /audit blockers/);
  }
  const input = readyInput();
  delete input.indexReport.indexes[0].duplicateCount;
  assert.throws(() => buildReleasePreflightReport(input), /duplicateCount/);
});

test('release CLI errors redact MongoDB credentials and password query values', () => {
  const message = sanitizeReleaseCliError(
    'mongodb+srv://real-user:real-password@private.example/asset?password=second-secret T!1aSecret',
  );
  assert.doesNotMatch(message, /real-user|real-password|second-secret|T!1aSecret/);
  assert.match(message, /mongodb\+srv:\/\/\*\*\*@private\.example/);
});

test('release preflight runner is hard-wired to read-only CLIs and audit URI', () => {
  const source = readFileSync(new URL('../release-preflight.js', import.meta.url), 'utf8');
  assert.match(source, /AUDIT_MONGODB_URI/);
  assert.match(source, /\['--dry-run', '--json'\]/);
  assert.doesNotMatch(source, /['"]--apply['"]/);
  assert.doesNotMatch(source, /MIGRATION_MONGODB_URI/);
});
