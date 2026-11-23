import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';

test('auth and user mutations enqueue audit inside their database transaction', async () => {
  const authSource = await fs.readFile(new URL('../routes/authRoutes.js', import.meta.url), 'utf8');
  const userSource = await fs.readFile(new URL('../routes/userRoutes.js', import.meta.url), 'utf8');

  for (const [name, source] of [['authRoutes', authSource], ['userRoutes', userSource]]) {
    assert.doesNotMatch(source, /logAudit\s*\(/, `${name} must not write audit after commit`);
    assert.match(source, /withTransactionalAudit\s*\(/);
    assert.match(source, /await\s+audit\s*\(\s*\{/);
  }

  assert.match(authSource, /User\.updateOne\([\s\S]*?\{\s*session\s*\}/);
  assert.match(userSource, /User\.create\([\s\S]*?\{\s*session\s*\}/);
  assert.match(userSource, /runTransaction:\s*withAdminMutationGuard/);
});
