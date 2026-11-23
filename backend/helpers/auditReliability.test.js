import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AuditReliabilityManager } from './auditReliability.js';

const EVENT_ID = '11111111-1111-4111-8111-111111111111';
const RECOVERED_EVENT_ID = '22222222-2222-4222-8222-222222222222';
const event = {
  action: 'CẬP NHẬT',
  entity: 'Thiết bị',
  entityId: 'TS-001',
  user: 'tester',
  details: 'Kiểm tra audit spool',
};

async function withTemporaryDirectory(work) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'asset-audit-spool-'));
  try {
    return await work(directory);
  } finally {
    const resolved = path.resolve(directory);
    assert.ok(resolved.startsWith(path.resolve(os.tmpdir())), 'test cleanup stays inside the OS temporary directory');
    await fs.rm(resolved, { recursive: true, force: true });
  }
}

test('audit event is durably spooled before database persistence', async () => {
  await withTemporaryDirectory(async (directory) => {
    let sawSpoolBeforePersist = false;
    const manager = new AuditReliabilityManager({
      idFactory: () => EVENT_ID,
      persistEvent: async () => {
        const files = await fs.readdir(directory);
        sawSpoolBeforePersist = files.some((name) => name === `audit-${EVENT_ID}.json`);
      },
    });
    await manager.initialize({ spoolDir: directory, replayIntervalMs: 0 });
    const result = await manager.record(event);

    assert.equal(sawSpoolBeforePersist, true);
    assert.deepEqual(result, { persisted: true, queued: false, eventId: EVENT_ID });
    assert.equal(manager.status().ready, true);
    assert.deepEqual(await fs.readdir(directory), []);
    await manager.shutdown({ replay: false });
  });
});

test('prepared transactional event preserves its committed id and timestamp', async () => {
  await withTemporaryDirectory(async (directory) => {
    const persisted = [];
    const manager = new AuditReliabilityManager({
      idFactory: () => RECOVERED_EVENT_ID,
      persistEvent: async (prepared) => persisted.push(prepared),
    });
    await manager.initialize({ spoolDir: directory, replayIntervalMs: 0 });
    const prepared = {
      eventId: EVENT_ID,
      ...event,
      createdAt: '2026-11-23T08:00:00.000Z',
    };
    const result = await manager.recordPrepared(prepared);

    assert.equal(result.eventId, EVENT_ID);
    assert.deepEqual(persisted, [prepared]);
    assert.deepEqual(await fs.readdir(directory), []);
    await manager.shutdown({ replay: false });
  });
});

test('database failure keeps the audit event on disk and degrades readiness', async () => {
  await withTemporaryDirectory(async (directory) => {
    const manager = new AuditReliabilityManager({
      idFactory: () => EVENT_ID,
      persistEvent: async () => { throw new Error('database unavailable'); },
    });
    await manager.initialize({ spoolDir: directory, replayIntervalMs: 0 });
    const result = await manager.record(event);

    assert.deepEqual(result, { persisted: false, queued: true, eventId: EVENT_ID });
    assert.equal(manager.status().ready, false);
    assert.equal(manager.status().pendingCount, 1);
    assert.deepEqual(await fs.readdir(directory), [`audit-${EVENT_ID}.json`]);
    await manager.shutdown({ replay: false });
  });
});

test('a new process replays a pending audit event idempotently from disk', async () => {
  await withTemporaryDirectory(async (directory) => {
    const failingManager = new AuditReliabilityManager({
      idFactory: () => RECOVERED_EVENT_ID,
      persistEvent: async () => { throw new Error('temporary outage'); },
    });
    await failingManager.initialize({ spoolDir: directory, replayIntervalMs: 0 });
    await failingManager.record(event);
    await failingManager.shutdown({ replay: false });

    const recovered = [];
    const recoveringManager = new AuditReliabilityManager({
      persistEvent: async (pendingEvent) => recovered.push(pendingEvent),
    });
    const status = await recoveringManager.initialize({ spoolDir: directory, replayIntervalMs: 0 });

    assert.equal(status.ready, true);
    assert.equal(status.pendingCount, 0);
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].eventId, RECOVERED_EVENT_ID);
    assert.equal(recovered[0].entityId, 'TS-001');
    assert.deepEqual(await fs.readdir(directory), []);
    await recoveringManager.shutdown({ replay: false });
  });
});

test('malformed spool content keeps readiness closed instead of being discarded', async () => {
  await withTemporaryDirectory(async (directory) => {
    await fs.writeFile(path.join(directory, `audit-${EVENT_ID}.json`), '{not-json', { mode: 0o600 });
    const manager = new AuditReliabilityManager({ persistEvent: async () => undefined });
    const status = await manager.initialize({ spoolDir: directory, replayIntervalMs: 0 });

    assert.equal(status.ready, false);
    assert.equal(status.pendingCount, 1);
    assert.deepEqual(await fs.readdir(directory), [`audit-${EVENT_ID}.json`]);
    await manager.shutdown({ replay: false });
  });
});
