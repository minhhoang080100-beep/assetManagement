import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { devNull } from 'node:os';

test('maintenance blocks real API and attachment routes but keeps both health handlers', async (t) => {
  Object.assign(process.env, {
    DOTENV_CONFIG_PATH: devNull,
    NODE_ENV: 'test',
    MONGODB_URI: 'mongodb://127.0.0.1:27017/maintenance-test',
    JWT_SECRET: 'maintenance-test-only',
    UPLOAD_STORAGE: 'gridfs',
    AUDIT_STORAGE: 'mongodb',
    RELEASE_MAINTENANCE_MODE: 'true',
  });
  const { default: app } = await import('../server.js');
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;

  for (const [method, path] of [
    ['POST', '/api/auth/login'],
    ['GET', '/api/equipments'],
    ['GET', '/uploads/report.pdf'],
    ['OPTIONS', '/api/auth/login'],
    ['POST', '/health/ready'],
    ['GET', '/health/live/other'],
  ]) {
    const response = await fetch(base + path, { method });
    assert.equal(response.status, 503, method + ' ' + path);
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
