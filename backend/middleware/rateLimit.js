function defaultKeyGenerator(req) {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

export function createRateLimiter({
  windowMs,
  max,
  maxBuckets = 10000,
  keyGenerator = defaultKeyGenerator,
  message = 'Quá nhiều yêu cầu. Vui lòng thử lại sau.',
  now = () => Date.now(),
}) {
  const buckets = new Map();

  const reject = (res, resetAt, currentTime) => {
    res.setHeader('Retry-After', String(Math.max(1, Math.ceil((resetAt - currentTime) / 1000))));
    return res.status(429).json({ message });
  };

  return (req, res, next) => {
    const key = String(keyGenerator(req) || 'unknown');
    const currentTime = now();
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= currentTime) {
      if (!bucket && buckets.size >= maxBuckets) {
        for (const [candidateKey, candidate] of buckets) {
          if (candidate.resetAt <= currentTime) buckets.delete(candidateKey);
        }
      }
      // Never let attacker-controlled usernames/IPs grow this in-memory map
      // without bound. When all slots are active, fail closed until the
      // earliest window expires rather than evicting a bucket and bypassing it.
      if (!bucket && buckets.size >= maxBuckets) {
        const earliestReset = Math.min(...[...buckets.values()].map((candidate) => candidate.resetAt));
        res.setHeader('RateLimit-Limit', String(max));
        res.setHeader('RateLimit-Remaining', '0');
        res.setHeader('RateLimit-Reset', String(Math.ceil(earliestReset / 1000)));
        return reject(res, earliestReset, currentTime);
      }
      bucket = { count: 0, resetAt: currentTime + windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    const remaining = Math.max(0, max - bucket.count);
    res.setHeader('RateLimit-Limit', String(max));
    res.setHeader('RateLimit-Remaining', String(remaining));
    res.setHeader('RateLimit-Reset', String(Math.ceil(bucket.resetAt / 1000)));

    if (bucket.count > max) {
      return reject(res, bucket.resetAt, currentTime);
    }
    return next();
  };
}

function combineRateLimiters(...limiters) {
  return (req, res, next) => {
    let index = 0;
    const runNext = () => {
      const limiter = limiters[index];
      index += 1;
      if (!limiter) return next();
      return limiter(req, res, runNext);
    };
    return runNext();
  };
}

const loginIpRateLimit = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 100,
  keyGenerator: defaultKeyGenerator,
  message: 'Địa chỉ truy cập đã thử đăng nhập quá nhiều lần. Vui lòng thử lại sau 15 phút.',
});

const loginUserRateLimit = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: (req) => `${defaultKeyGenerator(req)}:${String(req.body?.username || '').trim().toLowerCase()}`,
  message: 'Đăng nhập thất bại quá nhiều lần. Vui lòng thử lại sau 15 phút.',
});

export const loginRateLimit = combineRateLimiters(loginIpRateLimit, loginUserRateLimit);

export const uploadRateLimit = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  max: 30,
  keyGenerator: (req) => req.user?.id || defaultKeyGenerator(req),
  message: 'Bạn đã tải lên quá nhiều file. Vui lòng thử lại sau.',
});
