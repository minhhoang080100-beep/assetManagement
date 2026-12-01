import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import AuditLog from '../models/AuditLog.js';

const SPOOL_FILE_PATTERN = /^audit-[0-9a-f-]{36}\.json(?:\.tmp)?$/i;
const DIRECTORY_SYNC_UNSUPPORTED = new Set(['EBADF', 'EINVAL', 'EISDIR', 'ENOTSUP', 'EPERM']);

async function persistAuditEvent(event) {
  const result = await AuditLog.updateOne(
    { eventId: event.eventId },
    { $setOnInsert: event },
    {
      upsert: true,
      setDefaultsOnInsert: true,
      writeConcern: { w: 'majority', j: true, wtimeout: 5000 },
    },
  );
  if (!result.acknowledged) throw new Error('MongoDB chưa xác nhận ghi AuditLog.');
}

function assertAuditEvent(event) {
  if (!event || typeof event !== 'object') throw new Error('Audit event không hợp lệ.');
  for (const field of ['eventId', 'action', 'entity', 'user', 'createdAt']) {
    if (typeof event[field] !== 'string' || !event[field].trim()) {
      throw new Error(`Audit event thiếu ${field}.`);
    }
  }
  if (!/^[0-9a-f-]{36}$/i.test(event.eventId)) throw new Error('Audit eventId không hợp lệ.');
  if (Number.isNaN(Date.parse(event.createdAt))) throw new Error('Audit createdAt không hợp lệ.');
}

export class AuditReliabilityManager {
  constructor({ persistEvent = persistAuditEvent, idFactory = randomUUID, clock = () => new Date() } = {}) {
    this.persistEvent = persistEvent;
    this.idFactory = idFactory;
    this.clock = clock;
    this.initialized = false;
    this.storage = 'spool';
    this.spoolDir = '';
    this.pendingCount = 0;
    this.lastFailureAt = null;
    this.writeFailed = false;
    this.timer = null;
    this.chain = Promise.resolve();
  }

  status() {
    return Object.freeze({
      initialized: this.initialized,
      ready: this.initialized && this.pendingCount === 0 && !this.writeFailed,
      pendingCount: this.pendingCount,
      lastFailureAt: this.lastFailureAt,
    });
  }

  enqueue(work) {
    const run = this.chain.then(work, work);
    this.chain = run.catch(() => undefined);
    return run;
  }

  async syncDirectory() {
    let handle;
    try {
      handle = await fs.open(this.spoolDir, 'r');
      await handle.sync();
    } catch (error) {
      if (!DIRECTORY_SYNC_UNSUPPORTED.has(error?.code)) throw error;
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  async assertWritable() {
    const probePath = path.join(this.spoolDir, `.audit-write-probe-${this.idFactory()}`);
    let handle;
    try {
      handle = await fs.open(probePath, 'wx', 0o600);
      await handle.writeFile('audit-spool-write-probe', 'utf8');
      await handle.sync();
    } finally {
      await handle?.close().catch(() => undefined);
      await fs.unlink(probePath).catch((error) => {
        if (error?.code !== 'ENOENT') throw error;
      });
    }
  }

  async initialize({ storage = 'spool', spoolDir, replayIntervalMs = 5000 } = {}) {
    return this.enqueue(async () => {
      if (!['spool', 'mongodb'].includes(storage)) throw new Error('AUDIT_STORAGE không hợp lệ.');
      if (this.initialized && this.storage !== storage) {
        throw new Error('Không thể đổi nơi lưu audit khi backend đang chạy.');
      }
      this.storage = storage;
      if (storage === 'mongodb') {
        // Committed outbox rows are replayed by the database drain, including after a restart.
        this.initialized = true;
        return this.status();
      }
      const resolved = path.resolve(String(spoolDir || '').trim());
      if (!String(spoolDir || '').trim()) throw new Error('Thiếu thư mục audit spool.');
      if (this.initialized && this.spoolDir !== resolved) {
        throw new Error('Audit spool đã khởi tạo với thư mục khác.');
      }

      this.spoolDir = resolved;
      await fs.mkdir(this.spoolDir, { recursive: true, mode: 0o700 });
      await fs.chmod(this.spoolDir, 0o700).catch((error) => {
        if (error?.code !== 'EPERM') throw error;
      });
      await this.assertWritable();
      this.initialized = true;
      this.writeFailed = false;
      await this.replayLocked();

      if (!this.timer && replayIntervalMs > 0) {
        this.timer = setInterval(() => {
          void this.replay().catch((error) => {
            this.markFailure(error);
            console.error('Không thể replay audit spool:', error?.message || error);
          });
        }, replayIntervalMs);
        this.timer.unref?.();
      }
      return this.status();
    });
  }

  markFailure(error, { writeFailed = false } = {}) {
    this.lastFailureAt = this.clock().toISOString();
    if (writeFailed) this.writeFailed = true;
    return error;
  }

  async listSpoolFiles() {
    const names = await fs.readdir(this.spoolDir);
    return names.filter((name) => SPOOL_FILE_PATTERN.test(name)).sort();
  }

  async writeAhead(event) {
    const finalName = `audit-${event.eventId}.json`;
    const finalPath = path.join(this.spoolDir, finalName);
    const temporaryPath = `${finalPath}.tmp`;
    let handle;
    try {
      handle = await fs.open(temporaryPath, 'wx', 0o600);
      await handle.writeFile(`${JSON.stringify(event)}\n`, 'utf8');
      await handle.sync();
      await handle.close();
      handle = null;
      await fs.rename(temporaryPath, finalPath);
      await this.syncDirectory();
      return finalPath;
    } catch (error) {
      this.markFailure(error, { writeFailed: true });
      throw error;
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  async removeSpoolFile(filePath) {
    await fs.unlink(filePath);
    await this.syncDirectory();
  }

  async replayLocked() {
    if (!this.initialized) throw new Error('Audit spool chưa được khởi tạo.');
    if (this.storage === 'mongodb') return this.status();
    const files = await this.listSpoolFiles();
    this.pendingCount = files.length;
    if (files.length === 0) {
      this.lastFailureAt = null;
      this.writeFailed = false;
      return this.status();
    }

    for (const fileName of files) {
      const filePath = path.join(this.spoolDir, fileName);
      try {
        const event = JSON.parse(await fs.readFile(filePath, 'utf8'));
        assertAuditEvent(event);
        await this.persistEvent(event);
        await this.removeSpoolFile(filePath);
        this.pendingCount -= 1;
      } catch (error) {
        this.markFailure(error);
        console.error(`Audit spool còn ${this.pendingCount} bản ghi chưa đẩy được; tệp ${fileName}.`);
        break;
      }
    }

    if (this.pendingCount === 0) {
      this.lastFailureAt = null;
      this.writeFailed = false;
    }
    return this.status();
  }

  async replay() {
    return this.enqueue(() => this.replayLocked());
  }

  async recordPrepared(event) {
    return this.enqueue(async () => {
      if (!this.initialized) throw new Error('Bộ ghi audit chưa được khởi tạo.');
      assertAuditEvent(event);
      if (this.storage === 'mongodb') {
        // An error must propagate: the publisher can then retry the same durable outbox row.
        await this.persistEvent(event);
        return Object.freeze({ persisted: true, queued: false, eventId: event.eventId });
      }
      const filePath = await this.writeAhead(event);
      this.pendingCount += 1;

      try {
        await this.persistEvent(event);
        await this.removeSpoolFile(filePath);
        this.pendingCount -= 1;
        if (this.pendingCount === 0) this.lastFailureAt = null;
        return Object.freeze({ persisted: true, queued: false, eventId: event.eventId });
      } catch (error) {
        this.markFailure(error);
        console.error('AuditLog tạm thời được giữ trong spool bền vững:', error?.message || error);
        return Object.freeze({ persisted: false, queued: true, eventId: event.eventId });
      }
    });
  }

  async record({ action, entity, entityId, user, details }) {
    return this.recordPrepared({
      eventId: this.idFactory(),
      action: String(action || '').trim(),
      entity: String(entity || '').trim(),
      entityId: String(entityId || '').trim(),
      user: String(user || '').trim(),
      details: String(details || '').trim(),
      createdAt: this.clock().toISOString(),
    });
  }

  async shutdown({ replay = true } = {}) {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (!this.initialized) return this.status();
    if (!replay) {
      await this.chain;
      return this.status();
    }
    return this.replay();
  }
}

export const auditReliability = new AuditReliabilityManager();

export const initializeAuditReliability = (options) => auditReliability.initialize(options);
let lazyInitialization;
const ensureAuditReliabilityInitialized = async () => {
  if (!auditReliability.status().initialized) {
    if (String(process.env.NODE_ENV || 'development').toLowerCase() === 'production') {
      throw new Error('Bộ ghi audit production chưa được khởi tạo.');
    }
    lazyInitialization ||= auditReliability.initialize({
      storage: String(process.env.AUDIT_STORAGE || 'spool').trim().toLowerCase(),
      spoolDir: process.env.AUDIT_SPOOL_DIR || './.runtime/audit-spool',
    });
    await lazyInitialization;
  }
};
export const recordAuditReliably = async (event) => {
  await ensureAuditReliabilityInitialized();
  return auditReliability.record(event);
};
export const recordPreparedAuditReliably = async (event) => {
  await ensureAuditReliabilityInitialized();
  return auditReliability.recordPrepared(event);
};
export const replayPendingAudits = () => auditReliability.replay();
export const stopAuditReliability = (options) => auditReliability.shutdown(options);
export const getAuditReliabilityStatus = () => auditReliability.status();

export const auditReliabilityInternals = {
  assertAuditEvent,
  persistAuditEvent,
  SPOOL_FILE_PATTERN,
};
