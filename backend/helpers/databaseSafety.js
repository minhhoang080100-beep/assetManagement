import crypto from 'node:crypto';

const ALLOWED_PROTOCOLS = new Set(['mongodb:', 'mongodb+srv:']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const DISPOSABLE_DATABASE_TOKEN = /(?:^|[-_.])(test|testing|e2e|ci|dev|development|local|sandbox|scratch|seed|tmp|temp)(?:$|[-_.])/i;
const E2E_DATABASE_TOKEN = /(?:^|[-_.])(test|testing|e2e|codex)(?:$|[-_.])/i;
const PRODUCTION_DATABASE_TOKEN = /(?:^|[-_.])(prod|production|live)(?:$|[-_.])/i;
const SYSTEM_DATABASES = new Set(['admin', 'config', 'local']);
const MONGO_URI_PATTERN = /^(mongodb(?:\+srv)?):\/\/([^/?#]+)(\/[^?#]*)?([?#].*)?$/i;

export const REMOTE_RESET_CONFIRMATION = 'REMOTE_DISPOSABLE_ONLY';
export const REMOTE_E2E_CONFIRMATION = 'REMOTE_E2E_DISPOSABLE_ONLY';

const parseHostEndpoint = (hostEntry) => {
  const value = hostEntry.trim();
  if (!value) {
    throw new Error('MONGODB_URI chứa máy chủ trống.');
  }

  if (value.startsWith('[')) {
    const closingBracket = value.indexOf(']');
    if (closingBracket === -1) {
      throw new Error('MONGODB_URI có địa chỉ IPv6 không hợp lệ.');
    }
    return {
      host: value.slice(1, closingBracket).toLowerCase(),
      endpoint: value.toLowerCase(),
    };
  }

  return {
    host: value.split(':')[0].toLowerCase(),
    endpoint: value.toLowerCase(),
  };
};

export const inspectMongoTarget = (uri) => {
  if (!uri || typeof uri !== 'string') {
    throw new Error('Thiếu MONGODB_URI. Không thực hiện thao tác dữ liệu.');
  }

  const match = uri.trim().match(MONGO_URI_PATTERN);
  if (!match) {
    throw new Error('MONGODB_URI không hợp lệ hoặc không chỉ rõ máy chủ MongoDB.');
  }

  const protocol = `${match[1].toLowerCase()}:`;
  if (!ALLOWED_PROTOCOLS.has(protocol)) {
    throw new Error('MONGODB_URI phải dùng giao thức mongodb:// hoặc mongodb+srv://.');
  }

  const authority = match[2];
  const parsedEndpoints = authority.slice(authority.lastIndexOf('@') + 1)
    .split(',')
    .map(parseHostEndpoint);
  const hostList = parsedEndpoints.map(({ host }) => host);
  const endpoints = parsedEndpoints.map(({ endpoint }) => endpoint);
  const encodedDatabaseName = (match[3] || '').replace(/^\//, '');
  let databaseName;
  try {
    databaseName = decodeURIComponent(encodedDatabaseName).trim();
  } catch {
    throw new Error('Tên database trong MONGODB_URI không mã hóa hợp lệ.');
  }

  if (!databaseName || databaseName.includes('/')) {
    throw new Error('MONGODB_URI phải chỉ rõ chính xác một database.');
  }

  const normalizedDatabaseName = databaseName.toLowerCase();
  const isSystemDatabase = SYSTEM_DATABASES.has(normalizedDatabaseName);
  const hasProductionToken = PRODUCTION_DATABASE_TOKEN.test(databaseName);
  const isDisposable = DISPOSABLE_DATABASE_TOKEN.test(databaseName)
    && !isSystemDatabase
    && !hasProductionToken;
  const isLocal = protocol === 'mongodb:' && hostList.every((host) => LOOPBACK_HOSTS.has(host));

  return {
    databaseName,
    protocol,
    hosts: hostList,
    endpoints,
    isLocal,
    isDisposable,
    isSystemDatabase,
    hasProductionToken,
  };
};

export const mongoTargetFingerprint = (targetOrUri) => {
  const target = typeof targetOrUri === 'string'
    ? inspectMongoTarget(targetOrUri)
    : targetOrUri;
  const endpoints = Array.isArray(target?.endpoints) ? target.endpoints : target?.hosts;
  if (!target?.protocol || !target?.databaseName || !Array.isArray(endpoints)) {
    throw new Error('Không thể tạo fingerprint cho MongoDB target không hợp lệ.');
  }
  const canonical = JSON.stringify({
    protocol: target.protocol,
    endpoints: [...endpoints].map((endpoint) => String(endpoint).toLowerCase()).sort(),
    databaseName: target.databaseName,
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
};

const replaceMongoDatabaseName = (uri, databaseName) => {
  const match = uri.trim().match(MONGO_URI_PATTERN);
  if (!match) {
    throw new Error('MONGODB_URI không hợp lệ hoặc không chỉ rõ máy chủ MongoDB.');
  }
  return `${match[1]}://${match[2]}/${encodeURIComponent(databaseName)}${match[4] || ''}`;
};

const assertE2eDatabaseName = (target) => {
  if (!E2E_DATABASE_TOKEN.test(target.databaseName) || !target.isDisposable) {
    throw new Error(
      `Database E2E "${target.databaseName}" phải có nhãn test, e2e hoặc codex và không được có nhãn production.`,
    );
  }
};

export const buildIsolatedE2eMongoTarget = ({
  testUri,
  applicationUri,
  allowRemote,
  generatedDatabaseName = `codex_e2e_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`,
}) => {
  if (testUri) {
    const sourceTarget = inspectMongoTarget(testUri);
    assertE2eDatabaseName(sourceTarget);
    if (!sourceTarget.isLocal && allowRemote !== REMOTE_E2E_CONFIRMATION) {
      throw new Error(
        'TEST_MONGODB_URI là máy chủ từ xa. Phải xác nhận riêng ALLOW_REMOTE_E2E_DATABASE '
        + `bằng giá trị ${REMOTE_E2E_CONFIRMATION}.`,
      );
    }

    // TEST_MONGODB_URI identifies the approved disposable server, not a shared
    // database name. Give every invocation its own database so concurrent E2E
    // runs cannot drop another run's outbox or business rows.
    const uri = replaceMongoDatabaseName(testUri, generatedDatabaseName);
    const target = inspectMongoTarget(uri);
    assertE2eDatabaseName(target);
    return { uri, dbName: target.databaseName };
  }

  if (!applicationUri) {
    throw new Error('Thiếu TEST_MONGODB_URI hoặc MONGODB_URI local để chạy E2E.');
  }

  const applicationTarget = inspectMongoTarget(applicationUri);
  if (!applicationTarget.isLocal) {
    throw new Error(
      'Không được suy ra database E2E từ MONGODB_URI trên máy chủ từ xa. '
      + 'Hãy dùng MongoDB local hoặc đặt TEST_MONGODB_URI riêng.',
    );
  }

  const uri = replaceMongoDatabaseName(applicationUri, generatedDatabaseName);
  const target = inspectMongoTarget(uri);
  assertE2eDatabaseName(target);
  if (!target.isLocal) {
    throw new Error('Database E2E được suy ra phải nằm trên máy chủ loopback.');
  }

  return { uri, dbName: target.databaseName };
};

export const expectedDatabaseResetConfirmation = (operation, databaseName) => (
  `${String(operation || '').toUpperCase()}:${databaseName}`
);

export const assertDestructiveDatabaseTarget = ({
  uri,
  operation,
  confirmation,
  allowRemote,
  nodeEnv,
}) => {
  const normalizedOperation = String(operation || '').toUpperCase();
  if (!['CLEAR', 'SEED'].includes(normalizedOperation)) {
    throw new Error('Thao tác dữ liệu không hợp lệ; chỉ hỗ trợ CLEAR hoặc SEED.');
  }

  if (String(nodeEnv || '').toLowerCase() === 'production') {
    throw new Error('Từ chối thao tác hủy dữ liệu khi NODE_ENV=production.');
  }

  const target = inspectMongoTarget(uri);
  if (target.isSystemDatabase) {
    throw new Error(`Từ chối thao tác với database hệ thống "${target.databaseName}".`);
  }
  if (target.hasProductionToken) {
    throw new Error(`Từ chối database có dấu hiệu production: "${target.databaseName}".`);
  }
  if (!target.isDisposable) {
    throw new Error(
      `Database "${target.databaseName}" không được nhận diện là dữ liệu dùng một lần. `
      + 'Tên database phải có một nhãn độc lập như test, e2e, dev, local, sandbox, seed hoặc temp.',
    );
  }
  if (!target.isLocal && allowRemote !== REMOTE_RESET_CONFIRMATION) {
    throw new Error(
      'Từ chối thao tác hủy dữ liệu trên máy chủ từ xa. Chỉ database dùng một lần được xác nhận riêng mới được phép.',
    );
  }

  const expectedConfirmation = expectedDatabaseResetConfirmation(normalizedOperation, target.databaseName);
  if (confirmation !== expectedConfirmation) {
    throw new Error(
      `Thiếu xác nhận chính xác. Đặt CONFIRM_DATABASE_RESET=${expectedConfirmation} rồi chạy lại.`,
    );
  }

  return target;
};
