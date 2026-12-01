import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'vite';

test('a stale tab cannot submit with another token or log out its new owner', async (t) => {
  const storage = new Map([['token', 'fixture-a']]);
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key) => storage.get(key) ?? null,
    removeItem: (key) => storage.delete(key),
  } });
  const server = await createServer({
    configFile: false,
    envDir: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false, watch: null },
  });
  t.after(() => server.close());
  const { default: api } = await server.ssrLoadModule('/src/lib/api.ts');
  const pending = Promise.withResolvers();
  const fetchMock = t.mock.method(globalThis, 'fetch', () => pending.promise);

  const firstRequest = api.get('/api/equipments');
  assert.equal(fetchMock.mock.calls[0].arguments[1].headers.Authorization, 'Bearer fixture-a');
  storage.set('token', 'fixture-b');
  await assert.rejects(api.post('/api/repairs', {}), /Phiên đăng nhập đã thay đổi/);
  pending.resolve(Response.json({ message: 'expired' }, { status: 401 }));
  await assert.rejects(firstRequest, /Phiên đăng nhập đã thay đổi/);
  assert.equal(storage.get('token'), 'fixture-b');
  assert.equal(fetchMock.mock.callCount(), 1);
});

test('login can distinguish release maintenance from downtime without sending credentials', async (t) => {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null } });
  const server = await createServer({
    configFile: false,
    envDir: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false, watch: null },
  });
  t.after(() => server.close());
  const { default: api, isReleaseMaintenance } = await server.ssrLoadModule('/src/lib/api.ts');
  const fetchMock = t.mock.method(globalThis, 'fetch');
  for (const status of [200, 503]) {
    fetchMock.mock.mockImplementation(async () => Response.json({ maintenance: true }, { status }));
    await assert.rejects(api.checkLoginAvailability(), isReleaseMaintenance);
    const [url, options] = fetchMock.mock.calls.at(-1).arguments;
    assert.equal(url, '/health/ready');
    assert.equal(options.headers, undefined);
    assert.equal(options.body, undefined);
  }
  fetchMock.mock.mockImplementation(async () => Response.json({ status: 'not-ready' }, { status: 503 }));
  await assert.rejects(api.checkLoginAvailability(), (error) => error.status === 503 && !isReleaseMaintenance(error));
  fetchMock.mock.mockImplementation(async () => Response.json({ status: 'ready' }));
  await api.checkLoginAvailability();
  fetchMock.mock.mockImplementation(async () => Response.json({ code: 'RELEASE_MAINTENANCE' }, { status: 503 }));
  await assert.rejects(api.login('fixture', 'fixture'), isReleaseMaintenance);
});
