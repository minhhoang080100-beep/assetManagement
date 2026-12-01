import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { devNull } from 'node:os';

test('maintenance blocks real API and attachment routes but keeps both health handlers', async (t) => {
  const origin = 'https://frontend.example';
  Object.assign(process.env, {
    DOTENV_CONFIG_PATH: devNull,
    NODE_ENV: 'test',
    MONGODB_URI: 'mongodb://127.0.0.1:27017/maintenance-test',
    JWT_SECRET: 'maintenance-test-only',
    UPLOAD_STORAGE: 'gridfs',
    AUDIT_STORAGE: 'mongodb',
    RELEASE_MAINTENANCE_MODE: 'true',
    CORS_ORIGIN: origin,
  });
  const { default: app } = await import('../server.js');
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;

  const preflight = await fetch(base + '/api/auth/login', {
    method: 'OPTIONS',
    headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
  assert.equal(preflight.headers.get('access-control-allow-credentials'), 'true');
  for (const method of ['OPTIONS', 'POST']) {
    const denied = await fetch(base + '/api/auth/login', { method, headers: { Origin: 'https://unlisted.example' } });
    assert.equal(denied.status, 403);
    assert.equal(denied.headers.has('access-control-allow-origin'), false);
  }
  for (const [method, path] of [
    ['POST', '/api/auth/login'],
    ['GET', '/api/equipments'],
    ['GET', '/uploads/report.pdf'],
    ['POST', '/health/ready'],
    ['GET', '/health/live/other'],
  ]) {
    const response = await fetch(base + path, { method, headers: { Origin: origin } });
    assert.equal(response.status, 503, method + ' ' + path);
    assert.equal(response.headers.get('access-control-allow-origin'), origin);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal((await response.json()).code, 'RELEASE_MAINTENANCE');
  }
  const live = await fetch(base + '/health/live');
  assert.equal(live.status, 200);
  assert.deepEqual(await live.json(), { status: 'ok' });
  const ready = await fetch(base + '/health/ready');
  assert.equal(ready.status, 503);
  assert.deepEqual(await ready.json(), { status: 'not-ready', database: 'disconnected', maintenance: true });
  assert.equal((await fetch(base + '/health/live', { method: 'HEAD' })).status, 200);
  assert.equal((await fetch(base + '/health/ready', { method: 'HEAD' })).status, 503);
});
