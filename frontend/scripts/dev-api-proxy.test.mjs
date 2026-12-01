import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { createServer as createViteServer } from 'vite';

test('the local UI proxies API, attachments and health to the configured backend', async (t) => {
  const backend = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ path: req.url, origin: req.headers.origin ?? null }));
  });
  backend.listen(0, '127.0.0.1');
  await once(backend, 'listening');
  t.after(() => new Promise((resolve) => backend.close(resolve)));

  const previousTarget = process.env.VITE_API_URL;
  process.env.VITE_API_URL = 'http://127.0.0.1:' + backend.address().port;
  t.after(() => {
    if (previousTarget === undefined) delete process.env.VITE_API_URL;
    else process.env.VITE_API_URL = previousTarget;
  });
  const dev = await createViteServer({
    server: { host: '127.0.0.1', port: 0, strictPort: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  t.after(() => dev.close());
  await dev.listen();
  const local = 'http://127.0.0.1:' + dev.httpServer.address().port;
  for (const path of ['/health/ready', '/api/auth/me', '/uploads/document.pdf']) {
    const res = await fetch(local + path, { headers: { Origin: local } });
    assert.deepEqual(await res.json(), { path, origin: null });
  }
  const foreign = 'https://unlisted.example';
  const external = await fetch(local + '/api/auth/login', { method: 'POST', headers: { Origin: foreign } });
  assert.deepEqual(await external.json(), { path: '/api/auth/login', origin: foreign });
});
