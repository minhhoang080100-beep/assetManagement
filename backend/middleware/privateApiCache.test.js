import test from 'node:test';
import assert from 'node:assert/strict';
import privateApiCache from './privateApiCache.js';

test('API responses are never retained by browser or proxy caches', () => {
  const headers = new Map();
  let continued = false;
  privateApiCache({}, {
    setHeader(name, value) { headers.set(name.toLowerCase(), value); },
  }, () => { continued = true; });

  assert.equal(headers.get('cache-control'), 'no-store, private, max-age=0');
  assert.equal(headers.get('pragma'), 'no-cache');
  assert.equal(headers.get('expires'), '0');
  assert.equal(continued, true);
});
