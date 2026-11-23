import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  RELEASE_ACCOUNT_MIGRATION_ID,
  buildReleaseAccountPlan,
  buildReleaseManifest,
  generateTemporaryPassword,
  inspectReleaseAccountState,
  releaseAccountConfirmation,
  releaseAccountSourceFingerprint,
  validateReleaseManifestPath,
  writeReleaseManifestExclusive,
} from './releaseAccounts.js';

function users() {
  return [
    {
      _id: 'u1', username: 'admin_hcth', fullName: 'HCTH', role: 'ADMIN',
      department: 'Văn phòng Cảng - Phòng Hành chính tổng hợp', isActive: true,
      passwordVersion: undefined, mustChangePassword: undefined, updatedAt: '2026-11-01T00:00:00.000Z',
    },
    {
      _id: 'u2', username: 'tgd', fullName: 'Tổng Giám đốc', role: 'DIRECTOR',
      department: 'Ban TGĐ', isActive: true, passwordVersion: 2, mustChangePassword: false,
      updatedAt: '2026-11-02T00:00:00.000Z',
    },
  ];
}

test('account migration confirmation is bound to database and migration id', () => {
  assert.equal(
    releaseAccountConfirmation('asset-management'),
    `APPLY_ACCOUNTS:asset-management:${RELEASE_ACCOUNT_MIGRATION_ID}`,
  );
});

test('temporary passwords are strong and unique', () => {
  const values = new Set();
  for (let index = 0; index < 100; index += 1) {
    const value = generateTemporaryPassword();
    assert.ok(value.length >= 12);
    assert.match(value, /[A-Z]/);
    assert.match(value, /[a-z]/);
    assert.match(value, /\d/);
    assert.match(value, /[^\p{L}\p{N}\s]/u);
    values.add(value);
  }
  assert.equal(values.size, 100);
});

test('release plan creates separate system admin, converts HCTH and increments versions', () => {
  let serial = 0;
  const plan = buildReleaseAccountPlan(users(), {
    passwordGenerator: () => `T!1aDeterministicPassword${serial += 1}`,
  });
  assert.equal(plan.existingAccountCount, 2);
  assert.equal(plan.finalAccountCount, 3);
  assert.deepEqual(plan.createdUsernames, ['system_admin']);
  assert.deepEqual(plan.roleChanges, [{ username: 'admin_hcth', role: 'HCTH' }]);

  const hcth = plan.accounts.find((account) => account.username === 'admin_hcth');
  const director = plan.accounts.find((account) => account.username === 'tgd');
  const admin = plan.accounts.find((account) => account.username === 'system_admin');
  assert.equal(hcth.role, 'HCTH');
  assert.equal(hcth.nextPasswordVersion, 1);
  assert.equal(director.nextPasswordVersion, 3);
  assert.equal(admin.role, 'ADMIN');
  assert.equal(admin.isActive, true);
  assert.equal(new Set(plan.accounts.map((account) => account.temporaryPassword)).size, 3);

  const manifestText = JSON.stringify(buildReleaseManifest(plan));
  assert.match(manifestText, /temporaryPassword/);
  assert.doesNotMatch(JSON.stringify({ ...plan, accounts: undefined }), /DeterministicPassword/);
});

test('state inspection rejects normalized duplicate usernames and empty databases', () => {
  assert.throws(() => inspectReleaseAccountState([]), /không có tài khoản/i);
  assert.throws(() => inspectReleaseAccountState([
    users()[0],
    { ...users()[1], _id: 'u3', username: ' ADMIN_HCTH ' },
  ]), /trùng sau chuẩn hóa/i);
});

test('legacy login names are canonical in both the account plan and temporary credentials', () => {
  const [hcth, director] = users();
  const plan = buildReleaseAccountPlan([hcth, { ...director, username: ' TgD ' }]);
  assert.equal(plan.accounts.find((row) => row.id === director._id).username, 'tgd');
  assert.ok(buildReleaseManifest(plan).accounts.some((row) => row.username === 'tgd'));
});

test('account source fingerprint is order-independent and detects profile drift', () => {
  const current = users();
  assert.equal(releaseAccountSourceFingerprint(current), releaseAccountSourceFingerprint([...current].reverse()));
  assert.notEqual(
    releaseAccountSourceFingerprint(current),
    releaseAccountSourceFingerprint(current.map((user) => (
      user._id === 'u2' ? { ...user, passwordVersion: 3 } : user
    ))),
  );
});

test('manifest path must be absolute and outside the repository', () => {
  const repositoryRoot = path.resolve('D:/workspace/repository');
  assert.throws(
    () => validateReleaseManifestPath('relative.json', repositoryRoot),
    /tuyệt đối/i,
  );
  assert.throws(
    () => validateReleaseManifestPath(path.join(repositoryRoot, 'secrets.json'), repositoryRoot),
    /ngoài repository/i,
  );
  assert.throws(
    () => validateReleaseManifestPath(path.join(repositoryRoot, '..private', 'rotation.json'), repositoryRoot),
    /ngoài repository/i,
  );
  const outside = path.resolve(repositoryRoot, '..', 'secure', 'account-rotation.json');
  assert.equal(validateReleaseManifestPath(outside, repositoryRoot), outside);
});

test('manifest writer is exclusive and verifies the stored content', async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'asset-account-manifest-'));
  const repositoryRoot = path.join(tempRoot, 'repository');
  const secureDirectory = path.join(tempRoot, 'secure');
  await fs.mkdir(repositoryRoot);
  await fs.mkdir(secureDirectory);
  const outputPath = path.join(secureDirectory, 'rotation.json');
  try {
    const alias = path.join(tempRoot, 'repo-alias');
    await fs.symlink(repositoryRoot, alias, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(
      writeReleaseManifestExclusive({ outputPath: path.join(alias, 'rotation.json'), repositoryRoot, manifest: {} }),
      /ngoài repository/i,
    );
    assert.deepEqual(await fs.readdir(repositoryRoot), []);
    const result = await writeReleaseManifestExclusive({
      outputPath,
      repositoryRoot,
      manifest: { migrationId: RELEASE_ACCOUNT_MIGRATION_ID, accounts: [] },
    });
    assert.match(result.sha256, /^[a-f0-9]{64}$/);
    assert.ok(result.byteLength > 0);
    await assert.rejects(
      writeReleaseManifestExclusive({
        outputPath,
        repositoryRoot,
        manifest: { migrationId: RELEASE_ACCOUNT_MIGRATION_ID, accounts: [] },
      }),
      /EEXIST|exist/i,
    );
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});
