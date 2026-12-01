import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { devNull } from 'node:os';
import test from 'node:test';
import bcrypt from 'bcrypt';
import mongoose from 'mongoose';
import { buildIsolatedE2eMongoTarget } from '../helpers/databaseSafety.js';
import { ATTACHMENT_COOKIE_NAME } from '../helpers/attachmentSession.js';

test('admin pilot supports first login and restricts existing API and attachment sessions', {
  skip: !process.env.TEST_MONGODB_URI && 'Requires a disposable local MongoDB replica set via TEST_MONGODB_URI',
}, async (t) => {
  const { uri, dbName } = buildIsolatedE2eMongoTarget({ testUri: process.env.TEST_MONGODB_URI });
  Object.assign(process.env, {
    DOTENV_CONFIG_PATH: devNull, NODE_ENV: 'test', PORT: '0',
    MONGODB_URI: uri, JWT_SECRET: randomBytes(32).toString('hex'),
    RELEASE_MAINTENANCE_MODE: 'true', RELEASE_ADMIN_PILOT: 'true',
    UPLOAD_STORAGE: 'gridfs', AUDIT_STORAGE: 'mongodb',
  });
  const { startServer } = await import('../server.js');
  const { stopAuditReliability } = await import('../helpers/auditReliability.js');
  const { default: User } = await import('../models/User.js');
  const { default: RepairRequest } = await import('../models/RepairRequest.js');
  const client = await mongoose.mongo.MongoClient.connect(uri);
  const fixture = client.db(dbName);
  let ownsDatabase = false;
  let server;
  t.after(async () => {
    try {
      if (server) await new Promise((resolve) => server.close(resolve));
      await stopAuditReliability({ replay: false });
      await mongoose.disconnect();
      if (ownsDatabase) await fixture.dropDatabase();
    } finally {
      await client.close();
    }
  });
  assert.equal(await fixture.listCollections().hasNext(), false);
  await fixture.createCollection('auditoutboxes');
  ownsDatabase = true;
  server = await startServer({ host: '127.0.0.1' });
  const base = 'http://127.0.0.1:' + server.address().port;
  const password = 'SyntheticTemp1!';
  const newPassword = 'SyntheticNew2!';
  const account = {
    fullName: 'Pilot fixture', department: 'Test', password: await bcrypt.hash(password, 4),
    passwordVersion: 1, role: 'ADMIN', mustChangePassword: true, isActive: true,
  };
  const pilot = await User.create({ ...account, username: 'system_admin' });
  await User.create({ ...account, username: 'other_admin' });

  const bearer = (token) => ({ Authorization: 'Bearer ' + token });
  const get = (path, headers) => fetch(base + path, { headers });
  const post = (path, body, headers = {}) => fetch(base + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  const login = (username, password) => post('/api/auth/login', { username, password });
  const health = await (await get('/health/ready')).json();
  assert.equal(health.status, 'ready');
  assert.equal(health.adminPilot, true);
  assert.notEqual(health.maintenance, true);
  const denied = await login('other_admin', password);
  assert.equal(denied.status, 401);
  assert.deepEqual(await denied.json(), await (await login('system_admin', 'WrongPassword1!')).json());

  const first = await login('system_admin', password);
  assert.equal(first.status, 200);
  const { user, token } = await first.json();
  assert.equal(user.mustChangePassword, true);
  const locked = await get('/api/equipments', bearer(token));
  assert.equal(locked.status, 403);
  assert.equal((await locked.json()).code, 'PASSWORD_CHANGE_REQUIRED');
  assert.equal((await post('/api/auth/change-password', { currentPassword: password, newPassword }, bearer(token))).status, 200);
  assert.equal((await get('/api/auth/me', bearer(token))).status, 401);

  const authenticated = await login('system_admin', newPassword);
  assert.equal(authenticated.status, 200);
  const session = await authenticated.json();
  assert.equal(session.user.mustChangePassword, false);
  const headers = bearer(session.token);
  assert.equal((await get('/api/equipments', headers)).status, 200);
  const attachmentSession = await post('/api/auth/attachment-session', {}, headers);
  assert.equal(attachmentSession.status, 204);
  const cookie = attachmentSession.headers.getSetCookie()[0].split(';')[0];
  assert.ok(cookie.startsWith(ATTACHMENT_COOKIE_NAME + '='));
  const form = new FormData();
  const fileContents = '%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n';
  form.append('file', new Blob([fileContents], { type: 'application/pdf' }), 'pilot.pdf');
  const uploaded = await fetch(base + '/api/upload', { method: 'POST', body: form, headers });
  assert.equal(uploaded.status, 200);
  const { url } = await uploaded.json();
  await RepairRequest.create({ reqCode: 'PILOT-1', department: account.department, issue: 'Test repair', attachment: url });
  const file = await get(url, { Cookie: cookie });
  assert.equal(file.status, 200);
  assert.equal(await file.text(), fileContents);

  // The token and cookie stay within their normal lifetime as the DB identity changes.
  for (const identity of [
    { username: 'renamed_admin', role: 'ADMIN', isActive: true },
    { username: 'system_admin', role: 'HCTH', isActive: true },
    { username: 'system_admin', role: 'ADMIN', isActive: false },
  ]) {
    await User.updateOne({ _id: pilot._id }, { $set: identity });
    assert.equal((await login(identity.username, newPassword)).status, 401);
    assert.equal((await get('/api/equipments', headers)).status, 401);
    assert.equal((await get(url, { Cookie: cookie })).status, 401);
    assert.equal((await post('/api/auth/change-password', {}, headers)).status, 401);
  }
});
