import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { buildRuntimeConfig } from './runtimeConfig.js';

const durableRoot = path.join(path.parse(process.cwd()).root, 'var', 'data');
const durableUploadDir = path.join(durableRoot, 'uploads');
const durableAuditSpoolDir = path.join(durableRoot, 'audit-spool');

const productionEnv = {
  NODE_ENV: 'production',
  MONGODB_URI: 'mongodb+srv://user:password@example.mongodb.net/asset-management',
  JWT_SECRET: 'a-strong-random-production-key-1234567890',
  CORS_ORIGIN: 'https://assets.example.vn',
  UPLOAD_STORAGE: 'disk',
  UPLOAD_DIR: durableUploadDir,
  AUDIT_SPOOL_DIR: durableAuditSpoolDir,
};

test('release maintenance mode is opt-in and rejects invalid values', () => {
  assert.equal(buildRuntimeConfig(productionEnv).releaseMaintenanceMode, false);
  assert.equal(buildRuntimeConfig({ ...productionEnv, RELEASE_MAINTENANCE_MODE: 'true' }).releaseMaintenanceMode, true);
  assert.throws(() => buildRuntimeConfig({ ...productionEnv, RELEASE_MAINTENANCE_MODE: 'unknown' }), /RELEASE_MAINTENANCE_MODE/);
});

test('the admin pilot must be explicitly enabled within maintenance', () => {
  assert.equal(buildRuntimeConfig(productionEnv).releaseAdminPilot, false);
  const maintenance = { ...productionEnv, RELEASE_MAINTENANCE_MODE: 'true' };
  assert.equal(buildRuntimeConfig(maintenance).releaseAdminPilot, false);
  assert.equal(buildRuntimeConfig({ ...maintenance, RELEASE_ADMIN_PILOT: 'true' }).releaseAdminPilot, true);
  assert.throws(() => buildRuntimeConfig({ ...productionEnv, RELEASE_ADMIN_PILOT: 'true' }), /RELEASE_/);
  assert.throws(() => buildRuntimeConfig({ ...maintenance, RELEASE_ADMIN_PILOT: 'unknown' }), /RELEASE_ADMIN_PILOT/);
});

test('production config is fail-closed for secrets, CORS and durable uploads', () => {
  for (const key of ['MONGODB_URI', 'JWT_SECRET', 'CORS_ORIGIN', 'UPLOAD_STORAGE', 'UPLOAD_DIR', 'AUDIT_SPOOL_DIR']) {
    const env = { ...productionEnv };
    delete env[key];
    assert.throws(() => buildRuntimeConfig(env));
  }
  assert.throws(() => buildRuntimeConfig({ ...productionEnv, JWT_SECRET: 'change-this-secret-value-which-is-long' }));
  assert.throws(() => buildRuntimeConfig({ ...productionEnv, CORS_ORIGIN: '*' }));
  assert.throws(() => buildRuntimeConfig({ ...productionEnv, CORS_ORIGIN: 'https://assets.example.vn/path' }));
  assert.throws(() => buildRuntimeConfig({ ...productionEnv, CORS_ORIGIN: 'http://assets.example.vn' }));
  assert.throws(() => buildRuntimeConfig({ ...productionEnv, MONGOOSE_AUTO_INDEX: 'true' }));
  assert.throws(() => buildRuntimeConfig({ ...productionEnv, MONGOOSE_AUTO_CREATE: 'true' }));
  assert.throws(() => buildRuntimeConfig({ ...productionEnv, HCTH_LEGACY_ADMIN_COMPAT: 'true' }), /legacy/i);
  assert.throws(() => buildRuntimeConfig({ ...productionEnv, DEPUTY_APPROVAL_LEGACY_COMPAT: 'true' }), /legacy/i);
  assert.throws(() => buildRuntimeConfig({ ...productionEnv, BACKEND_INSTANCE_COUNT: '2' }), /một backend instance/);
  assert.throws(() => buildRuntimeConfig({ ...productionEnv, MONGODB_URI: 'mongodb+srv://user:password@example.mongodb.net/wrong-db' }), /asset-management/);
  assert.throws(() => buildRuntimeConfig({ ...productionEnv, MONGODB_URI: 'mongodb://127.0.0.1:27017/asset-management?tls=true' }), /loopback|local/);
  assert.throws(() => buildRuntimeConfig({ ...productionEnv, MONGODB_URI: 'mongodb://db.example.vn:27017/asset-management' }), /TLS/);
  assert.throws(() => buildRuntimeConfig({ ...productionEnv, MONGODB_URI: 'mongodb+srv://user:password@example.mongodb.net/asset-management?tls=false' }), /TLS/);
  assert.throws(() => buildRuntimeConfig({ ...productionEnv, MONGODB_URI: 'mongodb+srv://user:password@example.mongodb.net/asset-management?tlsInsecure=true' }), /TLS/);
  assert.throws(() => buildRuntimeConfig({ ...productionEnv, MONGODB_URI: 'mongodb+srv://user:password@example.mongodb.net/asset-management?tlsAllowInvalidCertificates=true' }), /TLS/);
  assert.throws(() => buildRuntimeConfig({ ...productionEnv, MONGODB_URI: 'mongodb+srv://user:password@example.mongodb.net/asset-management?tlsAllowInvalidHostnames=true' }), /TLS/);
  assert.equal(
    buildRuntimeConfig({ ...productionEnv, MONGODB_URI: 'mongodb://db.example.vn:27017/asset-management?tls=true' }).mongodbUri,
    'mongodb://db.example.vn:27017/asset-management?tls=true',
  );
});

test('production GridFS storage does not require a local upload directory', () => {
  const env = { ...productionEnv, UPLOAD_STORAGE: 'gridfs' };
  delete env.UPLOAD_DIR;
  const config = buildRuntimeConfig(env);
  assert.equal(config.uploadStorage, 'gridfs');
});

test('MongoDB audit storage can run on a diskless instance while preserving disk-upload checks', () => {
  const env = { ...productionEnv, AUDIT_STORAGE: 'mongodb', UPLOAD_STORAGE: 'gridfs' };
  delete env.UPLOAD_DIR;
  delete env.AUDIT_SPOOL_DIR;
  const config = buildRuntimeConfig(env);
  assert.equal(config.auditStorage, 'mongodb');
  assert.equal(config.auditSpoolDir, '');
  assert.throws(() => buildRuntimeConfig({ ...env, AUDIT_STORAGE: 'unknown' }), /AUDIT_STORAGE/);
  assert.throws(() => buildRuntimeConfig({ ...env, UPLOAD_STORAGE: 'disk' }), /UPLOAD_DIR/);
  assert.throws(() => buildRuntimeConfig({ ...env, UPLOAD_STORAGE: 'disk', UPLOAD_DIR: './uploads' }), /tuyệt đối/);
});

test('production durable paths are absolute, non-root and separated', () => {
  assert.throws(
    () => buildRuntimeConfig({ ...productionEnv, AUDIT_SPOOL_DIR: './.runtime/audit-spool' }),
    /tuyệt đối/,
  );
  assert.throws(
    () => buildRuntimeConfig({ ...productionEnv, UPLOAD_DIR: './uploads' }),
    /tuyệt đối/,
  );
  assert.throws(
    () => buildRuntimeConfig({ ...productionEnv, AUDIT_SPOOL_DIR: path.parse(process.cwd()).root }),
    /thư mục gốc/,
  );
  assert.throws(
    () => buildRuntimeConfig({ ...productionEnv, AUDIT_SPOOL_DIR: durableUploadDir }),
    /tách biệt/,
  );
  assert.throws(
    () => buildRuntimeConfig({
      ...productionEnv,
      AUDIT_SPOOL_DIR: path.join(durableUploadDir, 'audit-spool'),
    }),
    /không được lồng nhau/,
  );
  assert.throws(
    () => buildRuntimeConfig({ ...productionEnv, AUDIT_SPOOL_DIR: path.join(durableUploadDir, '..spool') }),
    /không được lồng nhau/,
  );
  assert.throws(
    () => buildRuntimeConfig({
      ...productionEnv,
      UPLOAD_DIR: path.join(durableAuditSpoolDir, 'uploads'),
    }),
    /không được lồng nhau/,
  );
});

test('production disables automatic collection and index creation by default', () => {
  const config = buildRuntimeConfig(productionEnv);
  assert.equal(config.autoIndex, false);
  assert.equal(config.autoCreate, false);
  assert.equal(config.backendInstanceCount, 1);
  assert.equal(config.auditSpoolDir, durableAuditSpoolDir);
  assert.equal(config.auditStorage, 'spool');
  assert.equal(config.trustProxy, 1);
  assert.deepEqual(config.corsOrigins, ['https://assets.example.vn']);
});

test('development keeps local defaults and validates explicit switches', () => {
  const config = buildRuntimeConfig({
    MONGODB_URI: 'mongodb://127.0.0.1:27017/asset-management-local',
    JWT_SECRET: 'local',
    CORS_ORIGIN: 'http://localhost:5173,http://127.0.0.1:5173',
  });
  assert.equal(config.nodeEnv, 'development');
  assert.equal(config.autoIndex, true);
  assert.equal(config.autoCreate, true);
  assert.equal(config.trustProxy, false);
  assert.equal(config.port, 5000);
  assert.equal(buildRuntimeConfig({
    MONGODB_URI: 'mongodb://127.0.0.1:27017/asset-management-e2e',
    JWT_SECRET: 'local',
    PORT: '0',
  }).port, 0);
  assert.throws(() => buildRuntimeConfig({
    MONGODB_URI: 'mongodb://127.0.0.1:27017/local',
    JWT_SECRET: 'local',
    MONGOOSE_AUTO_INDEX: 'sometimes',
  }));
});
