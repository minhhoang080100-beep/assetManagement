import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { request } from 'node:http';
import { mongoTargetFingerprint } from './databaseSafety.js';
import { catalogReceiverSettings, createCatalogReceiver, purchaseImport, verifyPublicCatalogGate } from '../run-catalog-2025-receiver.js';

const digest = value => createHash('sha256').update(value).digest();
const token = randomBytes(32).toString('hex');
const commit = 'c'.repeat(40);
const path = '/_ops/catalog-2025';
const data = { dataset: { items: [] }, baseline: {}, backupReference: 'fixture',
  retain: { id: 'example-id', code: 'example-code' } };
const body = JSON.stringify(data);
const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };

async function fixture(t, dependencies = {}) {
  const calls = [];
  const settings = { commit, tokenHash: digest(token), bodyHash: digest(body), deadline: 100,
    corsOrigins: ['https://frontend.example'] };
  const server = createCatalogReceiver(settings, { now: () => 0, verifyGate: async () => {},
    apply: async payload => { calls.push(payload); return { alreadyApplied: calls.length > 1, removed: 2, sensitive: 'hidden' }; },
    onError: () => {}, ...dependencies });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await server.whenIdle();
  });
  const url = 'http://127.0.0.1:' + server.address().port;
  const send = (input = body, auth = headers) => fetch(url + path, { method: 'POST', headers: auth, body: input });
  return { send, url, calls };
}

test('receiver requires the approved Render build, database target and full maintenance', () => {
  const uri = 'mongodb+srv://fixture.example/asset-management';
  const env = { NODE_ENV: 'production', RENDER: 'true', RENDER_SERVICE_ID: 'srv-dc78a7rrjlhs7396v0p0',
    CATALOG_EXPECTED_COMMIT: commit, RENDER_GIT_COMMIT: commit, RELEASE_MAINTENANCE_MODE: 'true',
    RELEASE_ADMIN_PILOT: 'false', MONGODB_URI: uri, CATALOG_TARGET_FINGERPRINT: mongoTargetFingerprint(uri),
    CATALOG_TOKEN_HASH: digest(token).toString('hex'), CATALOG_BODY_SHA256: digest(body).toString('hex'),
    CATALOG_DEADLINE: '2030-01-01T00:00:00Z', PORT: '10001' };
  assert.equal(catalogReceiverSettings(env).port, 10001);
  for (const [key, value] of Object.entries({ RENDER_SERVICE_ID: 'different', CATALOG_EXPECTED_SERVICE_ID: 'different',
    RENDER_GIT_COMMIT: 'd'.repeat(40), RELEASE_ADMIN_PILOT: 'true', MONGODB_URI: uri + '?tls=false',
    CATALOG_TARGET_FINGERPRINT: '1'.repeat(64), CATALOG_TOKEN_HASH: '', CATALOG_BODY_SHA256: 'xx', CATALOG_DEADLINE: '' })) {
    assert.throws(() => catalogReceiverSettings({ ...env, [key]: value }), key);
  }
});

test('public gate must see the same release serving both health and blocked business traffic', async () => {
  const healthy = { status: 'ready', maintenance: true, adminPilot: false, commit, receiver: 'catalog-2025-v1' };
  const blocked = { code: 'RELEASE_MAINTENANCE', commit, receiver: 'catalog-2025-v1' };
  const probe = (health, business, status = 503) => async url => url.endsWith('/health/ready')
    ? Response.json(health) : Response.json(business, { status });
  await verifyPublicCatalogGate(commit, probe(healthy, blocked));
  for (const mismatch of [probe({ ...healthy, adminPilot: true }, blocked), probe(healthy, { ...blocked, commit: 'old' }),
    probe({ ...healthy, receiver: 'other' }, blocked), probe(healthy, blocked, 200)]) {
    await assert.rejects(verifyPublicCatalogGate(commit, mismatch));
  }
});

test('HTTP receiver authenticates retries, only accepts the exact bytes and projects safe response fields', async t => {
  const { url, send, calls } = await fixture(t);
  const health = await fetch(url + '/health/ready', { headers: { origin: 'https://frontend.example' } });
  assert.equal(health.headers.get('access-control-allow-origin'), 'https://frontend.example');
  assert.deepEqual(await health.json(), { status: 'ready', maintenance: true, adminPilot: false, commit, receiver: 'catalog-2025-v1' });
  assert.equal((await fetch(url + '/api/equipments')).status, 503);
  assert.equal((await fetch(url + path)).status, 503);
  assert.equal((await send(body, { 'content-type': 'application/json' })).status, 401);
  assert.equal((await send(body, { ...headers, authorization: 'Bearer ' + 'a'.repeat(50) })).status, 401);
  assert.equal((await send(' ' + body)).status, 422);
  assert.equal((await send(body, { ...headers, 'content-encoding': 'gzip' })).status, 415);
  assert.equal((await send('a'.repeat(5 * 1024 * 1024 + 1))).status, 413);
  assert.equal(calls.length, 0);
  assert.deepEqual(await (await send()).json(), { ok: true, status: 'applied', removed: 2 });
  assert.equal((await send(body, {})).status, 401);
  assert.deepEqual(await (await send()).json(), { ok: true, status: 'already-applied', removed: 2 });
  assert.deepEqual(calls, [data, data]);
});

test('the purchase receiver accepts only a purchase envelope on its own route', async t => {
  const purchaseBody = JSON.stringify({ dataset: { items: [] } });
  const calls = [];
  const receiverFor = async payload => {
    const server = createCatalogReceiver({ commit, deadline: 100, tokenHash: digest(token), bodyHash: digest(payload) }, {
      operation: purchaseImport, now: () => 0, verifyGate: async () => {},
      apply: async data => { calls.push(data); return { issued: 3, existing: 2 }; },
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); server.close(); });
    return 'http://127.0.0.1:' + server.address().port;
  };
  const base = await receiverFor(purchaseBody);
  assert.equal((await (await fetch(base + '/health/ready')).json()).receiver, purchaseImport.marker);
  assert.equal((await fetch(base + path, { method: 'POST', headers, body: purchaseBody })).status, 503);
  const send = (host, payload) => fetch(host + purchaseImport.path, { method: 'POST', headers, body: payload });
  assert.deepEqual(await (await send(base, purchaseBody)).json(), { ok: true, status: 'applied', issued: 3, existing: 2 });
  assert.equal((await send(await receiverFor(body), body)).status, 400);
  assert.equal(calls.length, 1);
});

test('incomplete upload times out and releases the operation for a subsequent request', async t => {
  const { url, send, calls } = await fixture(t, { uploadTimeoutMs: 75 });
  const status = await new Promise((resolve, reject) => {
    const req = request(url + path, { method: 'POST', headers: { ...headers, 'content-length': 250 } }, res => {
      res.resume();
      res.once('end', () => { req.destroy(); resolve(res.statusCode); });
    });
    req.on('error', reject);
    req.write('{');
  });
  assert.equal(status, 408);
  assert.equal(calls.length, 0);
  assert.equal((await send()).status, 200);
});

test('closed window rejects new requests and rechecks expiration after the public probe', async t => {
  let clock = 10, probes = 0;
  const { send, calls } = await fixture(t, { now: () => clock, verifyGate: async () => { probes++; clock = 100; } });
  assert.equal((await send()).status, 410);
  assert.equal((await send()).status, 410);
  assert.equal(probes, 1);
  assert.equal(calls.length, 0);
});

test('concurrent request cannot enter apply and operational errors disclose no payload', async t => {
  let started, release;
  const applying = new Promise(resolve => { started = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const { send } = await fixture(t, { apply: async () => {
    started();
    await gate;
    throw new Error('Confidential database error');
  } });
  const first = send();
  await applying;
  try { assert.equal((await send()).status, 409); } finally { release(); }
  const result = await first;
  assert.equal(result.status, 500);
  assert.deepEqual(await result.json(), { code: 'CATALOG_APPLY_FAILED' });
});
