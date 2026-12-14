import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { z } from 'zod';
import AuditLog from '../models/AuditLog.js';
import Counter from '../models/Counter.js';
import Equipment from '../models/Equipment.js';
import { registerAdditionsFor2026 } from './importConditionDrafts.js';
import EquipmentDepartment from '../models/EquipmentDepartment.js';
import { VALID_EQUIPMENT_TYPES } from './constants.js';
import { UNIT_CODE_MAP } from './departments.js';
import { getRegisteredEquipmentCodePrefix, registerDepartmentCode, resolveIssuingDepartment } from './equipmentCodePrefix.js';
import { allocateDepartmentEquipmentBatch } from './equipmentCodes.js';
import { importedEquipmentId, normalizeEquipmentCode } from './equipmentIdentity.js';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const label = value => value.normalize('NFC').trim().replace(/\s+/gu, ' ');
const text = limit => z.string().trim().min(1).max(limit);
const inputSchema = z.object({
  period: z.literal(2026), sourceId: z.literal('office-purchases-2026'), sourceDigest: z.string().regex(/^[a-f0-9]{64}$/),
  items: z.array(z.object({
    sourceKey: text(200), importedCode: text(200), name: text(500), specs: z.string().trim().max(3000).nullish(),
    department: text(300), typeCode: z.enum(VALID_EQUIPMENT_TYPES), unit: text(100),
    abbreviation: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,12}$/).nullish(), sourceRef: text(500),
  }).strict()).min(1).max(1000),
}).strict();

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function prepare(input) {
  const { period, sourceId, sourceDigest, items } = inputSchema.parse(input);
  const keys = new Set(), tags = new Set();
  const rows = items.map(item => {
    const key = normalizeEquipmentCode(item.sourceKey), tag = normalizeEquipmentCode(item.importedCode);
    check(!keys.has(key) && !tags.has(tag) && !tag.startsWith('cnt-tb-'), 'Duplicate or reserved purchase identity');
    keys.add(key);
    tags.add(tag);
    const unit = Object.keys(UNIT_CODE_MAP).find(candidate => normalizeEquipmentCode(candidate) === normalizeEquipmentCode(label(item.unit)));
    const room = label(item.department).split(' - ');
    check(unit && room.length > 1 && normalizeEquipmentCode(room.shift()) === normalizeEquipmentCode(unit)
      && room.every(Boolean), 'Purchase department does not belong to its unit');
    const department = [unit, ...room].join(' - ');
    const facts = [period, sourceId, item.sourceKey, item.importedCode, item.name, item.specs || '', department,
      item.typeCode, unit, item.sourceRef];
    return {
      ...item, department, unit, factsDigest: hash(facts), id: importedEquipmentId(item.importedCode),
      positionId: 'purchase-position-' + hash([period, sourceId, key]),
    };
  });
  const positionIds = rows.map(row => row.positionId).sort();
  return { period, sourceId, sourceDigest, rows, positionIds, receiptId: 'purchase-batch-' + hash(positionIds) };
}

async function departmentFor(rows, session) {
  const { department, unit } = rows[0];
  const abbreviations = new Set(rows.map(r => r.abbreviation).filter(Boolean));
  check(abbreviations.size <= 1, 'Conflicting new department abbreviations');
  const [abbreviation] = abbreviations;
  const builtIn = getRegisteredEquipmentCodePrefix(department);
  const custom = await EquipmentDepartment.findById(label(department).toLocaleLowerCase('vi')).session(session).lean();
  if (builtIn || custom) {
    const issuer = await resolveIssuingDepartment(department, session);
    check(issuer.prefix.startsWith('CNT-TB-' + UNIT_CODE_MAP[unit] + '-'), 'Registered department unit mismatch');
    if (abbreviation) check(issuer.prefix === 'CNT-TB-' + UNIT_CODE_MAP[unit] + '-' + abbreviation, 'Registered department abbreviation differs');
    return issuer;
  }
  check(abbreviation, 'A new department requires its abbreviation');
  const prefix = 'CNT-TB-' + UNIT_CODE_MAP[unit] + '-' + abbreviation;
  // An older namespace can still have issued numbers after its department mapping disappears.
  check(!await Counter.exists({ key: 'equipment-department:' + prefix }).session(session)
    && !await Equipment.exists({ code: { $regex: '^' + prefix + '-[0-9]+$' } }).session(session),
  'New department prefix has a prior issuance history');
  return registerDepartmentCode(department, unit, abbreviation, session);
}

function recordFor(row, department, code, period, at) {
  const specs = row.specs ? 'Theo kế hoạch: ' + row.specs : undefined;
  return {
    _id: row.id, name: row.name, code, importedCode: row.importedCode, department, specs,
    purchaseYear: period, price: null, status: null, condition: null, assetProfile: { typeCode: row.typeCode },
    history: [{ date: at, type: 'Nhập kho', sourceId: row.sourceKey,
      description: 'Ghi nhận hồi tố thiết bị đã mua năm ' + period + '. Nguồn: ' + row.sourceRef + '.' }],
  };
}

function checkIdentity(asset, row, receipt) {
  check(asset && String(asset._id) === row.id && asset.code === receipt.code && asset.importedCode === row.importedCode
    && asset.history?.filter(event => event.sourceId === row.sourceKey).length === 1, 'Prior purchase identity changed or missing');
}

async function existingIdentities(rows, session) {
  const tags = rows.map(r => r.importedCode.normalize('NFKC'));
  const assets = await Equipment.find({ $or: [
    { _id: { $in: rows.map(r => r.id) } }, { importedCode: { $in: tags } }, { code: { $in: tags } },
    { legacyCode: { $in: tags } }, { 'history.sourceId': { $in: rows.map(r => r.sourceKey) } },
  ] }).collation({ locale: 'vi', strength: 2 }).select('code legacyCode importedCode history.sourceId').session(session).lean();
  const byId = new Map(assets.map(a => [String(a._id), a]));
  const tagsToIds = new Map(), keysToIds = new Map();
  for (const asset of assets) {
    const id = String(asset._id);
    for (const tag of [asset.code, asset.importedCode, asset.legacyCode].filter(Boolean)) {
      const k = normalizeEquipmentCode(tag);
      check(!tagsToIds.has(k) || tagsToIds.get(k) === id, 'An equipment alias is ambiguous');
      tagsToIds.set(k, id);
    }
    for (const h of asset.history || []) {
      if (!h.sourceId) continue;
      const k = normalizeEquipmentCode(h.sourceId);
      check(!keysToIds.has(k) || keysToIds.get(k) === id, 'A purchase position has multiple equipment records');
      keysToIds.set(k, id);
    }
  }
  return { byId, tagsToIds, keysToIds };
}

async function verifyCounters(receipts, session) {
  const expected = new Map();
  for (const r of receipts) {
    const match = /^(CNT-TB-[A-Z0-9]+-[A-Z0-9]+)-(\d+)$/.exec(r.code);
    check(match && match[1] === r.prefix && Number.isSafeInteger(Number(match[2])) && Number(match[2]) > 0, 'Invalid purchased equipment code');
    const key = 'equipment-department:' + r.prefix;
    expected.set(key, Math.max(expected.get(key) || 0, Number(match[2])));
  }
  const stored = await Counter.find({ key: { $in: [...expected.keys()] } }).select('key seq').session(session).lean();
  check(stored.length === expected.size && stored.every(c => Number.isSafeInteger(c.seq) && c.seq >= expected.get(c.key)), 'Purchase code counter mismatch');
}

async function appendInTransaction(plan, session) {
  const { rows, sourceId, period, sourceDigest, positionIds, receiptId } = plan;
  const journal = mongoose.connection.db.collection('release_migrations');
  const stored = await journal.find({ _id: { $in: [receiptId, ...positionIds] } }, { session }).toArray();
  const prior = new Map(stored.map(r => [r._id, r]));
  const batch = prior.get(receiptId);
  const matched = await existingIdentities(rows, session);
  const newRows = [], receipts = [];
  for (const row of rows) {
    const seen = prior.get(row.positionId);
    const owner = matched.tagsToIds.get(normalizeEquipmentCode(row.importedCode));
    const linked = matched.keysToIds.get(normalizeEquipmentCode(row.sourceKey));
    const asset = matched.byId.get(row.id);
    if (!seen) {
      check(!owner && !linked && !asset && !batch, 'Purchase identity is occupied without a matching receipt');
      newRows.push(row);
      continue;
    }
    check(seen.kind === 'purchased-equipment-position' && seen.period === period && seen.sourceId === sourceId
      && seen.sourceDigest === sourceDigest && seen.factsDigest === row.factsDigest && seen.equipmentId === row.id
      && seen.sourceKey === row.sourceKey && seen.importedCode === row.importedCode && owner === row.id && linked === row.id,
    'Previously recorded purchase facts differ');
    checkIdentity(asset, row, seen);
    if (row.abbreviation) check(seen.prefix === 'CNT-TB-' + UNIT_CODE_MAP[row.unit] + '-' + row.abbreviation, 'Recorded department abbreviation differs');
    receipts.push(seen);
  }
  const result = { issued: newRows.length, existing: receipts.length, alreadyApplied: !newRows.length, receiptId };
  if (batch) {
    check(batch.kind === 'purchased-equipment-batch' && batch.sourceId === sourceId && batch.sourceDigest === sourceDigest
      && batch.period === period && batch.positionIds?.length === positionIds.length && batch.positionIds.every((v,i) => v === positionIds[i])
      && await AuditLog.exists({ eventId: receiptId }).session(session), 'Prior purchase batch receipt or audit missing');
    await verifyCounters(receipts, session);
    return result;
  }
  const at = new Date(), documents = [], positions = [];
  const groups = Map.groupBy(newRows, r => normalizeEquipmentCode(r.department));
  for (const key of [...groups.keys()].sort()) {
    const group = groups.get(key);
    const issuer = await departmentFor(group, session);
    const { codes, department } = await allocateDepartmentEquipmentBatch(issuer.department, group.length, session);
    group.forEach((row,i) => {
      documents.push(recordFor(row, department, codes[i], period, at));
      positions.push({ _id: row.positionId, kind: 'purchased-equipment-position', period, sourceId, sourceDigest,
        sourceKey: row.sourceKey, importedCode: row.importedCode, sourceRef: row.sourceRef, factsDigest: row.factsDigest,
        equipmentId: row.id, department, code: codes[i], prefix: issuer.prefix, receiptId, at });
    });
  }
  if (documents.length) {
    const tags = documents.map(r => r.code);
    const clash = await Equipment.exists({ $or: [
      { code: { $in: tags } }, { legacyCode: { $in: tags } }, { importedCode: { $in: tags } },
    ] }).collation({ locale: 'vi', strength: 2 }).session(session);
    check(!clash, 'An allocated code is already used as an equipment label');
    const createdAssets = await Equipment.insertMany(documents, { session, ordered: true });
    await registerAdditionsFor2026(createdAssets, session, at);
    const inserted = await Equipment.find({ _id: { $in: documents.map(r => r._id) } }).session(session).lean();
    const byId = new Map(inserted.map(r => [String(r._id),r]));
    check(inserted.length === documents.length, 'Purchase insert was incomplete');
    for (const r of documents) {
      const asset = byId.get(r._id);
      check(asset && asset.code === r.code && asset.importedCode === r.importedCode && asset.name === r.name
        && asset.department === r.department && asset.purchaseYear === period && asset.specs === r.specs
        && asset.assetProfile?.typeCode === r.assetProfile.typeCode && asset.price === null && asset.status === null
        && asset.condition === null && asset.history?.length === 1 && asset.history[0].sourceId === r.history[0].sourceId,
      'Inserted equipment does not match the approved purchase');
    }
    await journal.insertMany(positions, { session, ordered: true });
  }
  await verifyCounters([...receipts, ...positions], session);
  await journal.insertOne({ _id: receiptId, kind: 'purchased-equipment-batch', period, sourceId, sourceDigest, positionIds,
    issued: result.issued, existing: result.existing, at }, { session });
  await AuditLog.create([{ eventId: receiptId, entity: 'Thiết bị', entityId: receiptId, action: 'NHẬP KHO',
    user: 'catalog-import', details: 'Ghi nhận mua sắm ' + period + ': thêm ' + result.issued + ', đối chiếu ' + result.existing + ' thiết bị.' }], { session });
  return result;
}

/** Used only by the authenticated maintenance receiver, for additive purchase registration. */
export async function appendPurchasedEquipment({ dataset }) {
  const plan = prepare(dataset);
  const session = await mongoose.startSession();
  try {
    const run = () => session.withTransaction(() => appendInTransaction(plan, session), {
      readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' }, readPreference: 'primary',
    });
    try { return await run(); }
    catch (error) {
      // A concurrent first registration can win a unique receipt, department, or equipment key.
      if (error.code !== 11000) throw error;
      return await run();
    }
  } finally { await session.endSession(); }
}
