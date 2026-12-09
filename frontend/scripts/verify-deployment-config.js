import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(scriptDirectory, '..');
const configPath = path.join(frontendRoot, 'vercel.json');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));

if (config.$schema !== 'https://openapi.vercel.sh/vercel.json') {
  throw new Error('vercel.json phải khai báo schema chính thức của Vercel.');
}

const globalHeaders = config.headers?.find((entry) => entry.source === '/(.*)')?.headers || [];
const headerMap = new Map(globalHeaders.map((entry) => [String(entry.key).toLowerCase(), String(entry.value)]));
const requiredHeaders = [
  'content-security-policy',
  'x-frame-options',
  'x-content-type-options',
  'referrer-policy',
  'permissions-policy',
  'strict-transport-security',
];

for (const name of requiredHeaders) {
  if (!headerMap.has(name)) throw new Error(`vercel.json thiếu security header ${name}.`);
}

const csp = headerMap.get('content-security-policy');
for (const directive of ["frame-ancestors 'none'", "object-src 'none'", "script-src 'self'"]) {
  if (!csp.includes(directive)) throw new Error(`Content-Security-Policy thiếu ${directive}.`);
}
if (headerMap.get('x-frame-options').toUpperCase() !== 'DENY') {
  throw new Error('X-Frame-Options phải là DENY.');
}
if (!headerMap.get('permissions-policy').split(',').some(rule => rule.trim() === 'camera=(self)')) {
  throw new Error('Quét tem kiểm kê cần cấp quyền camera cho chính trang ứng dụng.');
}

const serviceWorkerHeaders = config.headers?.find((entry) => entry.source === '/sw.js')?.headers || [];
const serviceWorkerCacheControl = serviceWorkerHeaders.find(
  (entry) => String(entry.key).toLowerCase() === 'cache-control',
)?.value;
if (!/no-cache/i.test(String(serviceWorkerCacheControl || ''))) {
  throw new Error('sw.js phải được phục vụ với Cache-Control no-cache.');
}

if (!config.rewrites?.some((entry) => entry.source === '/(.*)' && entry.destination === '/index.html')) {
  throw new Error('vercel.json thiếu SPA rewrite về /index.html.');
}

console.log('Deployment security config verified.');
