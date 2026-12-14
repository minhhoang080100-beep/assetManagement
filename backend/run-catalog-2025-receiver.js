import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import { inspectMongoTarget, mongoTargetFingerprint } from './helpers/databaseSafety.js';
import { runtimeConfigInternals } from './helpers/runtimeConfig.js';

const serviceId = 'srv-dc78a7rrjlhs7396v0p0';
const officialOrigin = 'https://cang-nghe-tinh-qlts-api.onrender.com';
const receiver = 'catalog-2025-v1';
const replacement = { marker: receiver, path: '/_ops/catalog-2025' };
export const purchaseImport = { marker: 'purchase-import-v1', path: '/_ops/purchase-import' };
export const conditionImport = { marker: 'inventory-condition-drafts-v1', path: '/_ops/condition-drafts' };
const maxBytes = 5 * 1024 * 1024;
const hexDigest = /^[a-f0-9]{64}$/;
const hash = value => createHash('sha256').update(value).digest();

export function catalogReceiverSettings(env) {
  const commit = env.CATALOG_EXPECTED_COMMIT;
  if (env.NODE_ENV !== 'production' || env.RENDER !== 'true'
    || env.RENDER_SERVICE_ID !== serviceId || (env.CATALOG_EXPECTED_SERVICE_ID && env.CATALOG_EXPECTED_SERVICE_ID !== serviceId)
    || env.RENDER_GIT_COMMIT !== commit || !/^[a-f0-9]{40}$/.test(commit || '')
    || env.RELEASE_MAINTENANCE_MODE !== 'true' || env.RELEASE_ADMIN_PILOT !== 'false') {
    throw new Error('INVALID_RENDER_RELEASE');
  }
  const target = inspectMongoTarget(env.MONGODB_URI);
  if (target.isLocal || target.databaseName !== 'asset-management'
    || !runtimeConfigInternals.hasMongoTransportSecurity(env.MONGODB_URI, target)
    || mongoTargetFingerprint(target) !== env.CATALOG_TARGET_FINGERPRINT) {
    throw new Error('INVALID_DATABASE_TARGET');
  }
  const deadline = Date.parse(env.CATALOG_DEADLINE);
  if (!hexDigest.test(env.CATALOG_BODY_SHA256 || '') || !hexDigest.test(env.CATALOG_TOKEN_HASH || '')
    || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(env.CATALOG_DEADLINE || '')
    || !Number.isFinite(deadline)) throw new Error('INVALID_OPERATION_SETTINGS');
  const port = Number(env.PORT || 10000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('INVALID_PORT');
  return { commit, deadline, port, tokenHash: Buffer.from(env.CATALOG_TOKEN_HASH, 'hex'),
    bodyHash: Buffer.from(env.CATALOG_BODY_SHA256, 'hex'), corsOrigins: runtimeConfigInternals.parseCorsOrigins(env.CORS_ORIGIN) };
}

export async function verifyPublicCatalogGate(commit, request = fetch, expectedReceiver = receiver) {
  const probe = path => request(officialOrigin + path, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15000) });
  const [ready, blocked] = await Promise.all([probe('/health/ready'), probe('/api/equipments')]);
  if (ready.status !== 200 || blocked.status !== 503) throw new Error('GATE_UNCONFIRMED');
  const [health, gate] = await Promise.all([ready.json(), blocked.json()]);
  if (health.status !== 'ready' || health.maintenance !== true || health.adminPilot !== false
    || health.commit !== commit || health.receiver !== expectedReceiver || gate.code !== 'RELEASE_MAINTENANCE'
    || gate.receiver !== expectedReceiver || gate.commit !== commit) throw new Error('GATE_UNCONFIRMED');
}

class RequestError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}

// Use an absolute upload deadline even when the client keeps sending small chunks.
function receiveBytes(req, timeoutMs) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    const timer = setTimeout(() => fail(408, 'UPLOAD_TIMEOUT'), timeoutMs);
    function clear() {
      clearTimeout(timer);
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('aborted', onAbort);
    }
    function fail(status, code) { clear(); reject(new RequestError(status, code)); }
    function onAbort() { fail(400, 'UPLOAD_INTERRUPTED'); }
    function onData(chunk) {
      size += chunk.length;
      if (size > maxBytes) return fail(413, 'BODY_TOO_LARGE');
      chunks.push(chunk);
    }
    function onEnd() { clear(); resolve(Buffer.concat(chunks, size)); }
    req.on('data', onData).once('end', onEnd).once('aborted', onAbort);
    // IncomingMessage can emit "error" after "aborted".
    req.once('error', onAbort);
  });
}

function checkedPayload(bytes, expectedHash, operation) {
  if (!timingSafeEqual(hash(bytes), expectedHash)) throw new RequestError(422, 'BODY_DIGEST_MISMATCH');
  let value;
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw new RequestError(400, 'INVALID_JSON'); }
  if (operation === purchaseImport || operation === conditionImport) {
    if (!value?.dataset || Object.keys(value).join(',') !== 'dataset') throw new RequestError(400, 'INVALID_PAYLOAD');
    return value;
  }
  if (!value || Object.keys(value).sort().join(',') !== 'backupReference,baseline,dataset,retain'
    || !value.dataset || !value.baseline || !value.retain || typeof value.backupReference !== 'string') {
    throw new RequestError(400, 'INVALID_PAYLOAD');
  }
  return value;
}

function writeJson(res, status, body) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function reportFailure(step, error) {
  const kind = ['MongoServerError', 'MongoTransactionError', 'MongoServerSelectionError', 'AssertionError',
    'ValidationError', 'TimeoutError'].includes(error?.name) ? error.name : 'Error';
  const dbCode = kind === 'MongoServerError' && Number.isSafeInteger(error.code) ? error.code : undefined;
  console.error(JSON.stringify({ operation: receiver, step, kind, dbCode }));
}

export function createCatalogReceiver(settings, {
  apply, operation = replacement, verifyGate = commit => verifyPublicCatalogGate(commit, fetch, operation.marker),
  now = Date.now, uploadTimeoutMs = 45000, onError = reportFailure,
}) {
  let active;
  const marker = { receiver: operation.marker, commit: settings.commit };
  const operationPath = operation.path;
  function checkDeadline() {
    if (now() >= settings.deadline) throw new RequestError(410, 'CATALOG_WINDOW_CLOSED');
  }
  const server = createServer({ requestTimeout: uploadTimeoutMs + 10000, headersTimeout: Math.min(15000, uploadTimeoutMs + 10000) }, async (req, res) => {
    if (req.url !== operationPath && settings.corsOrigins?.includes(req.headers.origin)) {
      res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
      res.setHeader('Vary', 'Origin');
    }
    if (req.method === 'GET' && req.url === '/health/ready') {
      return writeJson(res, 200, { status: 'ready', maintenance: true, adminPilot: false, ...marker });
    }
    if (req.method !== 'POST' || req.url !== operationPath) {
      return writeJson(res, 503, { code: 'RELEASE_MAINTENANCE', maintenance: true, ...marker });
    }
    let release;
    let step = 'authorize';
    try {
      const token = /^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(req.headers.authorization || '')?.[1];
      if (!token || !timingSafeEqual(hash(token), settings.tokenHash)) throw new RequestError(401, 'UNAUTHORIZED');
      checkDeadline();
      if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] || '')
        || req.headers['content-encoding']) throw new RequestError(415, 'REQUIRE_PLAIN_JSON');
      if (Number(req.headers['content-length']) > maxBytes) throw new RequestError(413, 'BODY_TOO_LARGE');
      if (active) throw new RequestError(409, 'OPERATION_IN_PROGRESS');
      active = new Promise(resolve => { release = resolve; });
      step = 'upload';
      const payload = checkedPayload(await receiveBytes(req, uploadTimeoutMs), settings.bodyHash, operation);
      checkDeadline();
      step = 'gate';
      await verifyGate(settings.commit);
      checkDeadline();
      step = 'apply';
      // Once accepted, finish the transaction even if the HTTP client disconnects.
      const result = await apply(payload);
      const publicResult = {};
      for (const key of ['issued', 'active', 'pending', 'registered', 'retained', 'removed', 'existing']) {
        if (Number.isSafeInteger(result?.[key])) publicResult[key] = result[key];
      }
      writeJson(res, 200, { ok: true, status: result?.alreadyApplied ? 'already-applied' : 'applied', ...publicResult });
    } catch (error) {
      if (!req.complete && !res.headersSent && !res.destroyed) {
        if (error instanceof RequestError && error.status === 408) res.setHeader('Connection', 'close');
        req.resume();
      }
      if (error instanceof RequestError) return writeJson(res, error.status, { code: error.code });
      onError(step, error);
      writeJson(res, step === 'gate' ? 503 : 500, { code: step === 'gate' ? 'GATE_UNCONFIRMED' : 'CATALOG_APPLY_FAILED' });
    } finally {
      if (release) { active = undefined; release(); }
    }
  });
  server.whenIdle = () => active || Promise.resolve();
  return server;
}

export async function runReceiver(operation, apply) {
  const settings = catalogReceiverSettings(process.env);
  await mongoose.connect(process.env.MONGODB_URI, { autoCreate: false, autoIndex: false,
    serverSelectionTimeoutMS: 12000, readPreference: 'primary', appName: 'qlts-render-' + operation.marker });
  const server = createCatalogReceiver(settings, { apply, operation });
  server.listen(settings.port, '0.0.0.0');
  server.once('error', async error => { reportFailure('listen', error); await mongoose.disconnect(); process.exitCode = 1; });
  process.once('SIGTERM', () => server.close(async () => {
    await server.whenIdle();
    await mongoose.disconnect();
  }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  import('./helpers/applyCatalog2025.js').then(({ applyCatalog2025 }) => runReceiver(replacement, applyCatalog2025))
    .catch(error => { reportFailure('startup', error); process.exitCode = 1; });
}
