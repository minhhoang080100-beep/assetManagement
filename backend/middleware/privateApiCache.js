/**
 * Authenticated API payloads contain operational and account data. Prevent
 * browser/proxy caches from retaining them after a user signs out on a shared
 * workstation. Protected attachment responses set their own equivalent
 * headers on the separate /uploads route.
 */
export default function privateApiCache(req, res, next) {
  res.setHeader('Cache-Control', 'no-store, private, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
}
