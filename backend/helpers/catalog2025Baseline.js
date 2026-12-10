import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import mongoose from 'mongoose';

const { BSON } = mongoose.mongo;
const auditCollections = ['auditlogs', 'auditoutboxes'];
const catalogCollections = [
  'assetlocations', 'counters', 'disposalobservations', 'disposalrequests', 'equipment',
  'equipmentdepartments', 'equipmentsupplements', 'inventoryaudits', 'inventorycampaigns',
  'maintenanceplans', 'procurementnotices', 'procurementplans', 'procurementrequests',
  'release_migrations', 'repairrequests',
];
const sha256 = input => createHash('sha256').update(input).digest('hex');
const validHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

function validateFingerprint(value) {
  if (!value || !Number.isSafeInteger(value.count) || value.count < 0 ||
      !Number.isSafeInteger(value.bytes) || value.bytes < 0 || !validHash(value.sha256)) {
    throw new Error('Invalid BSON backup fingerprint');
  }
}

async function* backupRecords(file) {
  let remainder = Buffer.alloc(0);
  for await (const chunk of createReadStream(file)) {
    let buffer = remainder.length ? Buffer.concat([remainder, chunk]) : chunk;
    while (buffer.length >= 4) {
      const size = buffer.readInt32LE(0);
      if (size < 5 || size > 16 * 1024 * 1024) throw new Error('Invalid BSON document size');
      if (buffer.length < size) break;
      yield buffer.subarray(0, size);
      buffer = buffer.subarray(size);
    }
    remainder = buffer;
  }
  if (remainder.length) throw new Error('Incomplete BSON backup');
}

async function compareRecords(records, expected, name, inspect) {
  validateFingerprint(expected);
  const hash = createHash('sha256');
  let count = 0;
  let bytes = 0;
  for await (const record of records) {
    if (!Buffer.isBuffer(record)) throw new Error('A raw BSON cursor is required');
    hash.update(record);
    count++;
    bytes += record.length;
    if (inspect) inspect(BSON.deserialize(record));
  }
  if (hash.digest('hex') !== expected.sha256 || bytes !== expected.bytes || count !== expected.count) {
    throw new Error('Catalog replacement baseline changed: ' + name);
  }
}

function addEquipmentAliases(aliases, equipment) {
  const id = String(equipment._id);
  for (const key of [id, equipment.code, equipment.legacyCode, equipment.importedCode]) {
    if (typeof key !== 'string' || !key.trim()) continue;
    const alias = key.trim().toUpperCase();
    if (aliases.has(alias) && aliases.get(alias) !== id) throw new Error('Ambiguous equipment alias in baseline');
    aliases.set(alias, id);
  }
}

function auditLinkHashes(aliases, collection, event) {
  const entityId = String(event.entityId ?? '').toUpperCase();
  const details = String(event.details ?? '').toUpperCase();
  const tokens = details.match(/[A-Z0-9]+(?:[._-][A-Z0-9]+)*/g) || [];
  const links = new Set();
  // The outbox and the delivered copy of one event have the same eventId.
  const eventKey = event.eventId ? ['event', String(event.eventId)] : [collection, String(event._id)];
  for (const token of [entityId, ...tokens]) {
    const target = aliases.get(token);
    if (target) links.add(sha256(JSON.stringify([...eventKey, target])));
  }
  return links;
}

/** Build a portable guard from the restricted MongoDB dump and its independently verified manifest hash. */
export async function buildCatalog2025Baseline(manifestPath, expectedManifestSha256) {
  const manifestBytes = await readFile(manifestPath);
  if (!validHash(expectedManifestSha256) || sha256(manifestBytes) !== expectedManifestSha256) {
    throw new Error('The backup manifest hash does not match');
  }
  const manifest = JSON.parse(manifestBytes);
  if (manifest.source !== 'asset-management') throw new Error('Unexpected source database in the backup');
  const files = path.join(path.dirname(manifestPath), manifest.source);
  const aliases = new Map();
  const auditLinks = new Set();
  const collections = {};
  for (const name of catalogCollections) {
    const saved = manifest.collections[name];
    validateFingerprint(saved);
    collections[name] = {count: saved.count, bytes: saved.bytes, sha256: saved.sha256};
  }
  await compareRecords(backupRecords(path.join(files, 'equipment.bson')), collections.equipment,
    'equipment', equipment => addEquipmentAliases(aliases, equipment));
  for (const name of auditCollections) {
    await compareRecords(backupRecords(path.join(files, name + '.bson')), manifest.collections[name], name, event => {
      for (const link of auditLinkHashes(aliases, name, event)) auditLinks.add(link);
    });
  }
  return {version: 1, manifestSha256: expectedManifestSha256, collections, auditLinks: [...auditLinks].sort()};
}

/** Run inside the same snapshot transaction as the replacement, before its first write. */
export async function verifyCatalog2025Baseline(db, session, baseline) {
  if (!session || !(session.inTransaction() || session.snapshotEnabled)) {
    throw new Error('Checking the catalog requires a transaction or snapshot session');
  }
  if (baseline?.version !== 1 || !validHash(baseline.manifestSha256) || !Array.isArray(baseline.auditLinks)
    || !baseline.auditLinks.every(validHash)) throw new Error('Invalid catalog replacement baseline');
  const aliases = new Map();
  for (const name of catalogCollections) {
    const cursor = db.collection(name).find({}, {session, raw: true, sort: {_id: 1}, batchSize: 100});
    const inspect = name === 'equipment' ? equipment => addEquipmentAliases(aliases, equipment) : undefined;
    await compareRecords(cursor, baseline.collections?.[name], name, inspect);
  }
  // Login and unrelated audit activity can continue. Only newly recorded references to this catalog block replacement.
  const knownLinks = new Set(baseline.auditLinks);
  for (const name of auditCollections) {
    const cursor = db.collection(name).find({}, {session, projection: {eventId: 1, entityId: 1, details: 1}});
    for await (const event of cursor) {
      for (const link of auditLinkHashes(aliases, name, event)) {
        if (!knownLinks.has(link)) throw new Error('A new audit reference to the prior catalog was recorded: ' + name);
      }
    }
  }
}
