import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import mongoose from 'mongoose';
import { buildCatalog2025Baseline, verifyCatalog2025Baseline } from './catalog2025Baseline.js';

const { BSON, ObjectId } = mongoose.mongo;

test('catalog guard permits unrelated logins, detects changed catalog BSON and newly linked audit events', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'catalog-baseline-test-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const folder = path.join(root, 'asset-management');
  await mkdir(folder);
  const equipment = {_id: new ObjectId(), code: 'C-EQ-001', legacyCode: 'C.OLD-002'};
  const prior = {_id: new ObjectId(), eventId: 'existing', details: 'Kiểm tra (C.OLD-002).'};
  const rows = {equipment: [equipment], auditlogs: [prior]};
  const names = ['assetlocations', 'counters', 'disposalobservations', 'disposalrequests', 'equipment',
    'equipmentdepartments', 'equipmentsupplements', 'inventoryaudits', 'inventorycampaigns',
    'maintenanceplans', 'procurementnotices', 'procurementplans', 'procurementrequests',
    'release_migrations', 'repairrequests', 'auditlogs', 'auditoutboxes'];
  const collections = {};
  const digest = data => createHash('sha256').update(data).digest('hex');
  for (const name of names) {
    rows[name] ||= [];
    const docs = rows[name];
    const data = Buffer.concat(docs.map(doc => BSON.serialize(doc)));
    collections[name] = {count: docs.length, bytes: data.length, sha256: digest(data)};
    await writeFile(path.join(folder, name + '.bson'), data);
  }
  const manifest = JSON.stringify({source: 'asset-management', collections});
  const file = path.join(root, 'manifest.json');
  await writeFile(file, manifest);
  await assert.rejects(buildCatalog2025Baseline(file, '0'.repeat(64)), /manifest hash/);
  const baseline = await buildCatalog2025Baseline(file, digest(manifest));
  assert.equal(baseline.auditLinks.length, 1);
  const db = {collection(name) {
    assert.notEqual(name, 'users');
    return {find(query, options) {
      return options.raw ? rows[name].map(doc => BSON.serialize(doc)) : rows[name];
    }};
  }};
  const session = {inTransaction: () => true};
  const verify = () => verifyCatalog2025Baseline(db, session, baseline);
  assert.deepEqual(baseline, JSON.parse(JSON.stringify(baseline)));
  await verify();
  rows.auditlogs.push({_id: new ObjectId(), details: 'Đăng nhập'});
  rows.auditoutboxes.push({...prior, _id: 'existing'});
  await verify();
  rows.auditlogs.push({_id: new ObjectId(), entityId: equipment._id.toHexString()});
  await assert.rejects(verify(), /new audit reference/);
  rows.auditlogs.pop();
  rows.auditoutboxes.push({_id: 'new-event', details: 'C-EQ-001'});
  await assert.rejects(verify(), /new audit reference/);
  rows.auditoutboxes.pop();
  equipment.code = 'C-EQ-002';
  await assert.rejects(verify(), /baseline changed: equipment$/);
});
