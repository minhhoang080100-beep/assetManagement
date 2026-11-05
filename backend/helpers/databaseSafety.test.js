import assert from 'node:assert/strict';
import test from 'node:test';
import {
  REMOTE_RESET_CONFIRMATION,
  REMOTE_E2E_CONFIRMATION,
  assertDestructiveDatabaseTarget,
  buildIsolatedE2eMongoTarget,
  expectedDatabaseResetConfirmation,
  inspectMongoTarget,
} from './databaseSafety.js';

const assertAllowed = (overrides = {}) => assertDestructiveDatabaseTarget({
  uri: 'mongodb://127.0.0.1:27017/asset-management-local',
  operation: 'CLEAR',
  confirmation: 'CLEAR:asset-management-local',
  allowRemote: '',
  nodeEnv: 'development',
  ...overrides,
});

test('nhận diện database local dùng một lần', () => {
  const target = assertAllowed();
  assert.equal(target.databaseName, 'asset-management-local');
  assert.equal(target.isLocal, true);
  assert.equal(target.isDisposable, true);
});

test('hỗ trợ URI replica set chỉ gồm các địa chỉ loopback', () => {
  const target = inspectMongoTarget(
    'mongodb://user:secret@localhost:27017,127.0.0.1:27018/assets-e2e?replicaSet=rs0',
  );
  assert.equal(target.isLocal, true);
  assert.equal(target.databaseName, 'assets-e2e');
});

test('từ chối URI thiếu tên database', () => {
  assert.throws(
    () => inspectMongoTarget('mongodb://127.0.0.1:27017'),
    /phải chỉ rõ chính xác một database/,
  );
});

test('từ chối database thật có tên mơ hồ', () => {
  assert.throws(
    () => assertAllowed({
      uri: 'mongodb://127.0.0.1:27017/asset-management',
      confirmation: 'CLEAR:asset-management',
    }),
    /không được nhận diện là dữ liệu dùng một lần/,
  );
});

test('từ chối database production dù tên cũng chứa test', () => {
  assert.throws(
    () => assertAllowed({
      uri: 'mongodb://127.0.0.1:27017/assets-production-test',
      confirmation: 'CLEAR:assets-production-test',
    }),
    /dấu hiệu production/,
  );
});

test('từ chối database hệ thống', () => {
  assert.throws(
    () => assertAllowed({
      uri: 'mongodb://127.0.0.1:27017/local',
      confirmation: 'CLEAR:local',
    }),
    /database hệ thống/,
  );
});

test('từ chối mọi thao tác khi NODE_ENV=production', () => {
  assert.throws(
    () => assertAllowed({ nodeEnv: 'production' }),
    /NODE_ENV=production/,
  );
});

test('từ chối database từ xa nếu chưa có xác nhận riêng', () => {
  assert.throws(
    () => assertAllowed({
      uri: 'mongodb+srv://user:secret@example.mongodb.net/assets-e2e',
      confirmation: 'CLEAR:assets-e2e',
    }),
    /máy chủ từ xa/,
  );
});

test('chỉ cho phép database từ xa dùng một lần khi có đủ hai xác nhận', () => {
  const target = assertAllowed({
    uri: 'mongodb+srv://user:secret@example.mongodb.net/assets-e2e',
    confirmation: 'SEED:assets-e2e',
    operation: 'SEED',
    allowRemote: REMOTE_RESET_CONFIRMATION,
  });
  assert.equal(target.isLocal, false);
  assert.equal(target.databaseName, 'assets-e2e');
});

test('xác nhận phải khớp cả thao tác và tên database', () => {
  assert.throws(
    () => assertAllowed({ confirmation: 'SEED:asset-management-local' }),
    /CONFIRM_DATABASE_RESET=CLEAR:asset-management-local/,
  );
  assert.equal(
    expectedDatabaseResetConfirmation('seed', 'assets-test'),
    'SEED:assets-test',
  );
});

test('thông báo lỗi không làm lộ thông tin xác thực trong URI', () => {
  let message = '';
  try {
    assertAllowed({
      uri: 'mongodb+srv://private-user:very-secret@example.mongodb.net/assets',
      confirmation: 'CLEAR:assets',
      allowRemote: REMOTE_RESET_CONFIRMATION,
    });
  } catch (error) {
    message = error.message;
  }
  assert.ok(message);
  assert.doesNotMatch(message, /private-user|very-secret/);
});

test('E2E mặc định chỉ suy ra database mới trên MongoDB loopback', () => {
  const target = buildIsolatedE2eMongoTarget({
    applicationUri: 'mongodb://127.0.0.1:27017/assets-local?directConnection=true',
    generatedDatabaseName: 'codex_e2e_fixed',
  });
  assert.equal(target.dbName, 'codex_e2e_fixed');
  assert.equal(
    target.uri,
    'mongodb://127.0.0.1:27017/codex_e2e_fixed?directConnection=true',
  );
});

test('E2E không suy ra database trên cluster ứng dụng từ xa', () => {
  assert.throws(
    () => buildIsolatedE2eMongoTarget({
      applicationUri: 'mongodb+srv://user:secret@example.mongodb.net/assets-production',
    }),
    /Không được suy ra database E2E/,
  );
});

test('E2E từ xa bắt buộc TEST_MONGODB_URI và opt-in riêng', () => {
  const input = {
    testUri: 'mongodb+srv://user:secret@example.mongodb.net/assets-e2e',
  };
  assert.throws(
    () => buildIsolatedE2eMongoTarget(input),
    /ALLOW_REMOTE_E2E_DATABASE/,
  );
  const target = buildIsolatedE2eMongoTarget({
    ...input,
    allowRemote: REMOTE_E2E_CONFIRMATION,
  });
  assert.equal(target.dbName, 'assets-e2e');
});

test('E2E từ chối TEST_MONGODB_URI có tên mơ hồ hoặc production', () => {
  assert.throws(
    () => buildIsolatedE2eMongoTarget({
      testUri: 'mongodb://127.0.0.1:27017/assets',
    }),
    /phải có nhãn test, e2e hoặc codex/,
  );
  assert.throws(
    () => buildIsolatedE2eMongoTarget({
      testUri: 'mongodb://127.0.0.1:27017/assets-production-e2e',
    }),
    /không được có nhãn production/,
  );
});
