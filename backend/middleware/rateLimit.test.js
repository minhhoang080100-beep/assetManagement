import test from 'node:test';
import assert from 'node:assert/strict';
import { createRateLimiter, loginRateLimit } from './rateLimit.js';

function response() {
  return {
    headers: {},
    statusCode: 200,
    body: undefined,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
}

test('rate limiter blocks only after the configured allowance and publishes retry metadata', () => {
  let currentTime = 1000;
  const limiter = createRateLimiter({ windowMs: 10000, max: 2, now: () => currentTime });
  const req = { ip: '127.0.0.1' };
  let nextCount = 0;
  for (let index = 0; index < 2; index += 1) {
    const res = response();
    limiter(req, res, () => { nextCount += 1; });
    assert.equal(res.statusCode, 200);
  }
  const blocked = response();
  limiter(req, blocked, () => { nextCount += 1; });
  assert.equal(nextCount, 2);
  assert.equal(blocked.statusCode, 429);
  assert.ok(Number(blocked.headers['Retry-After']) > 0);

  currentTime += 10001;
  const reset = response();
  limiter(req, reset, () => { nextCount += 1; });
  assert.equal(nextCount, 3);
});

test('rate limiter bounds attacker-controlled keys without evicting active limits', () => {
  let currentTime = 1000;
  const limiter = createRateLimiter({
    windowMs: 10000,
    max: 2,
    maxBuckets: 2,
    keyGenerator: (req) => req.key,
    now: () => currentTime,
  });
  let nextCount = 0;

  for (const key of ['first', 'second']) {
    limiter({ key }, response(), () => { nextCount += 1; });
  }
  const overflow = response();
  limiter({ key: 'third' }, overflow, () => { nextCount += 1; });
  assert.equal(overflow.statusCode, 429);
  assert.equal(nextCount, 2);
  assert.ok(Number(overflow.headers['Retry-After']) > 0);

  // The first active key was not evicted just to make room for an attacker.
  limiter({ key: 'first' }, response(), () => { nextCount += 1; });
  const firstBlocked = response();
  limiter({ key: 'first' }, firstBlocked, () => { nextCount += 1; });
  assert.equal(firstBlocked.statusCode, 429);

  currentTime += 10001;
  const afterExpiry = response();
  limiter({ key: 'third' }, afterExpiry, () => { nextCount += 1; });
  assert.equal(afterExpiry.statusCode, 200);
});

test('login limiter also caps aggregate attempts from one address', () => {
  let nextCount = 0;
  for (let index = 0; index < 100; index += 1) {
    const res = response();
    loginRateLimit({ ip: '198.51.100.77', body: { username: `candidate-${index}` } }, res, () => {
      nextCount += 1;
    });
    assert.equal(res.statusCode, 200);
  }

  const blocked = response();
  loginRateLimit({ ip: '198.51.100.77', body: { username: 'candidate-101' } }, blocked, () => {
    nextCount += 1;
  });
  assert.equal(nextCount, 100);
  assert.equal(blocked.statusCode, 429);
});
