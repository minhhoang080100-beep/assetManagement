import { inspectMongoTarget } from './databaseSafety.js';
import path from 'node:path';

const TRUE_VALUES = new Set(['1', 'true', 'yes', 'on']);
const FALSE_VALUES = new Set(['0', 'false', 'no', 'off']);
const ALLOWED_NODE_ENVS = new Set(['development', 'test', 'production']);

function parseBoolean(value, fallback, name) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (TRUE_VALUES.has(normalized)) return true;
  if (FALSE_VALUES.has(normalized)) return false;
  throw new Error(`${name} phải là true hoặc false.`);
}

function parsePositiveInteger(value, fallback, name, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} phải là số nguyên từ ${min} đến ${max}.`);
  }
  return parsed;
}

function parseCorsOrigins(value) {
  const origins = String(value || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  for (const origin of origins) {
    if (origin === '*') throw new Error('CORS_ORIGIN không được dùng ký tự đại diện * trong cấu hình vận hành.');
    let parsed;
    try {
      parsed = new URL(origin);
    } catch {
      throw new Error(`CORS_ORIGIN không hợp lệ: ${origin}`);
    }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin !== origin) {
      throw new Error(`CORS_ORIGIN phải là origin HTTP/HTTPS, không kèm đường dẫn: ${origin}`);
    }
  }
  return origins;
}

function parseTrustProxy(value, production) {
  if (value === undefined || value === null || String(value).trim() === '') return production ? 1 : false;
  const normalized = String(value).trim().toLowerCase();
  if (FALSE_VALUES.has(normalized)) return false;
  if (TRUE_VALUES.has(normalized)) return 1;
  return parsePositiveInteger(value, 1, 'TRUST_PROXY', { min: 1, max: 10 });
}

function hasMongoTransportSecurity(uri, target) {
  const query = String(uri).split('?')[1] || '';
  const options = new Map();
  try {
    for (const pair of query.split('&').filter(Boolean)) {
      const [rawKey, rawValue = ''] = pair.split('=', 2);
      options.set(decodeURIComponent(rawKey).toLowerCase(), decodeURIComponent(rawValue).toLowerCase());
    }
  } catch {
    return false;
  }

  if (['tls', 'ssl'].some((key) => options.get(key) === 'false')) return false;
  for (const key of [
    'tlsinsecure',
    'tlsallowinvalidcertificates',
    'tlsallowinvalidhostnames',
  ]) {
    if (options.get(key) === 'true') return false;
  }
  return target.protocol === 'mongodb+srv:'
    || options.get('tls') === 'true'
    || options.get('ssl') === 'true';
}

function isPathInside(parentPath, candidatePath) {
  const relative = path.relative(path.resolve(parentPath), path.resolve(candidatePath));
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function assertAbsoluteNonRootPath(value, name) {
  if (!path.isAbsolute(value)) {
    throw new Error(`${name} production phải là đường dẫn tuyệt đối trên ổ lưu trữ bền vững.`);
  }
  const resolved = path.resolve(value);
  if (resolved === path.parse(resolved).root) {
    throw new Error(`${name} production không được trỏ tới thư mục gốc của hệ thống.`);
  }
  return resolved;
}

export function buildRuntimeConfig(env = process.env) {
  const nodeEnv = String(env.NODE_ENV || 'development').trim().toLowerCase();
  if (!ALLOWED_NODE_ENVS.has(nodeEnv)) {
    throw new Error('NODE_ENV phải là development, test hoặc production.');
  }
  const production = nodeEnv === 'production';
  const mongodbUri = String(env.MONGODB_URI || '').trim();
  const jwtSecret = String(env.JWT_SECRET || '');
  const corsOrigins = parseCorsOrigins(env.CORS_ORIGIN);
  const uploadDir = String(env.UPLOAD_DIR || '').trim();
  const uploadStorage = String(env.UPLOAD_STORAGE || (production ? '' : 'disk')).trim().toLowerCase();
  const auditStorage = String(env.AUDIT_STORAGE || 'spool').trim().toLowerCase();
  if (!['spool', 'mongodb'].includes(auditStorage)) {
    throw new Error('AUDIT_STORAGE phải là spool hoặc mongodb.');
  }
  const auditSpoolDir = auditStorage === 'spool'
    ? String(env.AUDIT_SPOOL_DIR || (production ? '' : './.runtime/audit-spool')).trim()
    : '';
  const autoIndex = parseBoolean(env.MONGOOSE_AUTO_INDEX, !production, 'MONGOOSE_AUTO_INDEX');
  const autoCreate = parseBoolean(env.MONGOOSE_AUTO_CREATE, !production, 'MONGOOSE_AUTO_CREATE');
  const hcthLegacyCompat = parseBoolean(env.HCTH_LEGACY_ADMIN_COMPAT, false, 'HCTH_LEGACY_ADMIN_COMPAT');
  const deputyLegacyCompat = parseBoolean(env.DEPUTY_APPROVAL_LEGACY_COMPAT, false, 'DEPUTY_APPROVAL_LEGACY_COMPAT');
  const releaseMaintenanceMode = parseBoolean(env.RELEASE_MAINTENANCE_MODE, false, 'RELEASE_MAINTENANCE_MODE');
  const releaseAdminPilot = parseBoolean(env.RELEASE_ADMIN_PILOT, false, 'RELEASE_ADMIN_PILOT');
  if (releaseAdminPilot && !releaseMaintenanceMode) {
    throw new Error('RELEASE_ADMIN_PILOT yêu cầu RELEASE_MAINTENANCE_MODE=true.');
  }
  const backendInstanceCount = parsePositiveInteger(
    env.BACKEND_INSTANCE_COUNT,
    1,
    'BACKEND_INSTANCE_COUNT',
    { min: 1, max: 100 },
  );

  if (!mongodbUri) throw new Error('MONGODB_URI chưa được cấu hình.');
  if (!jwtSecret) throw new Error('JWT_SECRET chưa được cấu hình.');

  if (production) {
    const mongoTarget = inspectMongoTarget(mongodbUri);
    if (mongoTarget.databaseName !== 'asset-management') {
      throw new Error('MONGODB_URI production phải trỏ chính xác tới database asset-management.');
    }
    if (mongoTarget.isLocal) {
      throw new Error('MONGODB_URI production không được trỏ tới MongoDB loopback/local.');
    }
    if (!hasMongoTransportSecurity(mongodbUri, mongoTarget)) {
      throw new Error('MONGODB_URI production phải dùng TLS hợp lệ; không được tắt TLS hoặc bỏ qua kiểm tra chứng thư/hostname.');
    }
    if (jwtSecret.length < 32 || /change|replace|secret|password/i.test(jwtSecret)) {
      throw new Error('JWT_SECRET production phải là chuỗi ngẫu nhiên tối thiểu 32 ký tự, không dùng giá trị mẫu.');
    }
    if (corsOrigins.length === 0) {
      throw new Error('CORS_ORIGIN bắt buộc trong production và phải liệt kê đúng frontend được phép.');
    }
    if (corsOrigins.some((origin) => new URL(origin).protocol !== 'https:')) {
      throw new Error('CORS_ORIGIN production chỉ được dùng HTTPS.');
    }
    if (!['disk', 'gridfs'].includes(uploadStorage)) {
      throw new Error('UPLOAD_STORAGE production bắt buộc là disk hoặc gridfs.');
    }
    if (uploadStorage === 'disk' && !uploadDir) {
      throw new Error('UPLOAD_DIR bắt buộc trong production và phải trỏ tới ổ lưu trữ bền vững.');
    }
    const resolvedUploadDir = uploadStorage === 'disk' ? assertAbsoluteNonRootPath(uploadDir, 'UPLOAD_DIR') : '';
    if (auditStorage === 'spool') {
      if (!auditSpoolDir) {
        throw new Error('AUDIT_SPOOL_DIR bắt buộc trong production khi AUDIT_STORAGE=spool.');
      }
      const resolvedAuditSpoolDir = assertAbsoluteNonRootPath(auditSpoolDir, 'AUDIT_SPOOL_DIR');
      if (resolvedUploadDir && (isPathInside(resolvedUploadDir, resolvedAuditSpoolDir)
        || isPathInside(resolvedAuditSpoolDir, resolvedUploadDir))) {
        throw new Error('UPLOAD_DIR và AUDIT_SPOOL_DIR production phải là hai thư mục tách biệt, không được lồng nhau.');
      }
    }
    if (autoIndex || autoCreate) {
      throw new Error('Production không được bật MONGOOSE_AUTO_INDEX hoặc MONGOOSE_AUTO_CREATE; hãy dùng migration có kiểm soát.');
    }
    if (hcthLegacyCompat || deputyLegacyCompat) {
      throw new Error('Production không được bật cờ tương thích quyền legacy HCTH/PTGĐ.');
    }
    if (backendInstanceCount > 1) {
      throw new Error('Rate limiter hiện lưu trong bộ nhớ; production chỉ được chạy một backend instance cho đến khi dùng limiter phân tán.');
    }
  }
  if (!['disk', 'gridfs'].includes(uploadStorage)) {
    throw new Error('UPLOAD_STORAGE phải là disk hoặc gridfs.');
  }

  return Object.freeze({
    nodeEnv,
    production,
    mongodbUri,
    jwtSecret,
    corsOrigins,
    uploadDir,
    uploadStorage,
    auditStorage,
    auditSpoolDir,
    releaseMaintenanceMode,
    releaseAdminPilot,
    trustProxy: parseTrustProxy(env.TRUST_PROXY, production),
    autoIndex,
    autoCreate,
    backendInstanceCount,
    mongoMaxPoolSize: parsePositiveInteger(env.MONGODB_MAX_POOL_SIZE, 20, 'MONGODB_MAX_POOL_SIZE', { min: 1, max: 200 }),
    port: parsePositiveInteger(env.PORT, 5000, 'PORT', { min: production ? 1 : 0, max: 65535 }),
  });
}

export const runtimeConfigInternals = {
  hasMongoTransportSecurity,
  parseBoolean,
  parseCorsOrigins,
  parseTrustProxy,
};
