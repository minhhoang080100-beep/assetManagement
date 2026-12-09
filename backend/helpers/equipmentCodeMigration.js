import { createHash, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { inferEquipmentType } from './assetProfile.js';
import { getRegisteredEquipmentCodePrefix } from './equipmentCodePrefix.js';
import { normalizeEquipmentCode } from './equipmentIdentity.js';

const version = 'equipment-department-codes-v1';
const counterNamespace = 'equipment-department:';
const numberedCode = /^(CNT-TB-[A-Z0-9]+-[A-Z0-9]+)-([0-9]+)$/u;
const canonicalCode = /^(CNT-TB-[A-Z0-9]+-[A-Z0-9]+)-([0-9]{3,})$/u;
const prefixFormat = /^CNT-TB-[A-Z0-9]+-[A-Z0-9]+$/u;
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const normalizeDepartment = value => String(value ?? '').normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('vi');
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const equipmentCodeReceiptId = digest => `${version}:${digest}`;
const journalKey = plan => equipmentCodeReceiptId(plan.digest);
const idOf = row => String(row._id);
const fields = { _id: 1, code: 1, legacyCode: 1, importedCode: 1, department: 1, 'assetProfile.typeCode': 1 };

function claim(identities, tag, id) {
  if (!tag) return;
  const key = normalizeEquipmentCode(tag);
  const previous = identities.get(key);
  if (!key || (previous && previous !== id)) throw new Error(`Mã hoặc bí danh không phân biệt được giữa các thiết bị: ${tag}.`);
  identities.set(key, id);
}

function highWater(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Số thứ tự của phòng ban không hợp lệ.');
  return value;
}

// The plan uses the owner on the register at cutover. Existing department codes
// stay permanent even when they now belong to a different owner.
export function buildEquipmentCodePlan(assets, counters, customDepartments) {
  const custom = new Map(customDepartments.map(row => [normalizeDepartment(row.department), row.prefix]));
  const highest = new Map(), counterValues = new Map(), identities = new Map();
  const pending = [];
  for (const counter of counters) {
    if (!counter.key?.startsWith(counterNamespace)) continue;
    const prefix = counter.key.slice(counterNamespace.length);
    const seq = highWater(counter.seq);
    if (counterValues.has(prefix)) throw new Error(`Có nhiều bộ đếm cho ${prefix}.`);
    counterValues.set(prefix, seq);
    highest.set(prefix, seq);
  }
  for (const asset of assets) {
    const id = idOf(asset);
    if (!/^[a-f\d]{24}$/i.test(id) || !asset.code || typeof asset.code !== 'string') {
      throw new Error('Có thiết bị thiếu mã hoặc định danh MongoDB hợp lệ.');
    }
    for (const tag of [asset.code, asset.legacyCode, asset.importedCode]) {
      claim(identities, tag, id);
      const numbered = numberedCode.exec(String(tag || '').normalize('NFKC').toUpperCase());
      if (numbered) highest.set(numbered[1], Math.max(highest.get(numbered[1]) ?? 0, highWater(Number(numbered[2]))));
    }
    if (canonicalCode.test(asset.code) && Number(asset.code.split('-').at(-1)) > 0) continue;
    if (asset.legacyCode && asset.legacyCode !== asset.code) throw new Error(`Thiết bị ${asset.code} đã có một mã cũ khác.`);
    const prefix = getRegisteredEquipmentCodePrefix(asset.department) || custom.get(normalizeDepartment(asset.department));
    if (!prefixFormat.test(prefix || '')) throw new Error(`Chưa có mã phòng ban quản lý cho thiết bị ${asset.code} (${asset.department || '?'}).`);
    const type = inferEquipmentType(asset);
    pending.push({
      id, department: asset.department, prefix, oldCode: asset.code, importedCode: asset.importedCode ?? null,
      // A fallback TB continues to resolve as TB without adding a new fact.
      retainedType: asset.assetProfile?.typeCode ?? null,
      derivedType: !asset.assetProfile?.typeCode && type !== 'TB' ? type : null,
    });
  }
  pending.sort((a, b) => compare(a.prefix, b.prefix) || compare(a.oldCode, b.oldCode) || compare(a.id, b.id));
  const reservations = new Map();
  const entries = pending.map(row => {
    const { prefix, ...entry } = row;
    const next = highWater((highest.get(prefix) ?? 0) + 1);
    const newCode = `${prefix}-${String(next).padStart(3, '0')}`;
    claim(identities, newCode, row.id);
    highest.set(prefix, next);
    reservations.set(prefix, { prefix, previous: counterValues.get(prefix) ?? null, last: next });
    return { ...entry, newCode };
  });
  const plan = { version, catalogCount: assets.length, entries, reservations: [...reservations.values()] };
  return { ...plan, digest: digest(plan) };
}

export function validateEquipmentCodePlan(plan) {
  if (plan?.version !== version || !Array.isArray(plan.entries) || !Array.isArray(plan.reservations)
    || !Number.isSafeInteger(plan.catalogCount) || plan.catalogCount < plan.entries.length) {
    throw new Error('Bảng đối chiếu mã không hợp lệ.');
  }
  const { version: planVersion, catalogCount, entries, reservations } = plan;
  if (plan.digest !== digest({ version: planVersion, catalogCount, entries, reservations })) {
    throw new Error('Nội dung bảng đối chiếu đã thay đổi sau khi lập.');
  }
}

export async function readEquipmentCodePlan(db, session) {
  const assets = await db.collection('equipment').find({}, { projection: fields, session }).toArray();
  const counters = await db.collection('counters').find({ key: /^equipment-department:/ }, { projection: { key: 1, seq: 1 }, session }).toArray();
  const custom = await db.collection('equipmentdepartments').find({}, { projection: { department: 1, prefix: 1 }, session }).toArray();
  return buildEquipmentCodePlan(assets, counters, custom);
}

async function requireUniqueIndex(db, collection, field) {
  const indexes = await db.collection(collection).listIndexes().toArray();
  if (!indexes.some(index => index.unique && Object.keys(index.key).length === 1 && index.key[field] === 1
    && !index.sparse && !index.partialFilterExpression)) throw new Error(`Thiếu chỉ mục unique cho ${collection}.${field}.`);
}

export async function applyEquipmentCodePlan(db, session, plan, { actor, backupReference }) {
  validateEquipmentCodePlan(plan);
  if (!session?.inTransaction()) throw new Error('Chuyển mã yêu cầu một giao dịch MongoDB đang hoạt động.');
  if (!actor?.trim() || !backupReference?.trim()) throw new Error('Cần đầu mối vận hành và bản sao lưu đã xác minh.');
  const journal = db.collection('release_migrations');
  const previous = await journal.findOne({ _id: journalKey(plan) }, { session });
  if (previous) {
    await verifyEquipmentCodePlan(db, session, plan);
    return { applied: 0, alreadyApplied: true };
  }
  const current = await readEquipmentCodePlan(db, session);
  if (current.digest !== plan.digest) throw new Error('Danh mục, mã nguồn hoặc bộ đếm đã thay đổi. Hãy lập lại bảng đối chiếu.');
  if (!plan.entries.length) return { applied: 0, alreadyApplied: true };
  // DDL is performed by the release-index migration, outside this transaction.
  await requireUniqueIndex(db, 'equipment', 'code');
  await requireUniqueIndex(db, 'counters', 'key');
  const now = new Date(), eventId = randomUUID();
  for (const reservation of plan.reservations) {
    const key = counterNamespace + reservation.prefix;
    if (reservation.previous === null) {
      await db.collection('counters').insertOne({ key, seq: reservation.last, createdAt: now, updatedAt: now }, { session });
    } else {
      const result = await db.collection('counters').updateOne({ key, seq: reservation.previous },
        { $set: { seq: reservation.last, updatedAt: now } }, { session });
      if (result.matchedCount !== 1) throw new Error(`Bộ đếm ${key} đã thay đổi.`);
    }
  }
  const updates = plan.entries.map(row => ({ updateOne: {
    filter: { _id: new mongoose.Types.ObjectId(row.id), code: row.oldCode, department: row.department },
    update: [{ $set: {
      code: { $literal: row.newCode }, legacyCode: { $literal: row.oldCode },
      ...(row.derivedType && { assetProfile: { $mergeObjects: ['$assetProfile', { typeCode: row.derivedType }] } }),
    } }],
  } }));
  const result = await db.collection('equipment').bulkWrite(updates, { ordered: true, session });
  if (result.matchedCount !== updates.length || result.modifiedCount !== updates.length) {
    throw new Error('Số hồ sơ đã đổi mã không khớp bảng đối chiếu. Hủy giao dịch.');
  }
  await journal.insertOne({ _id: journalKey(plan), version, digest: plan.digest, plan, catalogCount: plan.catalogCount,
    changed: updates.length, appliedAt: now, appliedBy: actor, backupReference, eventId }, { session });
  await db.collection('auditoutboxes').insertOne({ _id: eventId, eventId, createdAt: now, user: actor,
    action: 'ĐỔI MÃ', entity: 'Thiết bị', entityId: journalKey(plan),
    details: `Đổi mã cho ${updates.length} thiết bị thuộc ${plan.reservations.length} phòng ban. Bảng đối chiếu ${plan.digest}.`,
  }, { session });
  await verifyEquipmentCodePlan(db, session, plan, { atCutover: true });
  return { applied: updates.length, alreadyApplied: false };
}

export async function verifyEquipmentCodePlan(db, session, plan, { atCutover = false } = {}) {
  validateEquipmentCodePlan(plan);
  const assets = await db.collection('equipment').find({}, { projection: fields, session }).toArray();
  const byId = new Map(assets.map(asset => [idOf(asset), asset]));
  const identities = new Map();
  for (const asset of assets) {
    if (!canonicalCode.test(asset.code) || Number(asset.code.split('-').at(-1)) < 1) {
      throw new Error(`Danh mục vẫn có mã cũ: ${asset.code}.`);
    }
    for (const tag of [asset.code, asset.legacyCode, asset.importedCode]) claim(identities, tag, idOf(asset));
  }
  for (const row of plan.entries) {
    const asset = byId.get(row.id);
    if (!asset || asset.code !== row.newCode || asset.legacyCode !== row.oldCode || (asset.importedCode ?? null) !== row.importedCode) {
      throw new Error(`Đối chiếu mã thất bại ở thiết bị ${row.oldCode}.`);
    }
    if (atCutover && (asset.department !== row.department || (asset.assetProfile?.typeCode ?? null) !== (row.retainedType || row.derivedType))) {
      throw new Error(`Chưa bảo toàn đơn vị quản lý hoặc loại thiết bị của ${row.oldCode}.`);
    }
  }
  const counters = await db.collection('counters').find({ key: /^equipment-department:/ }, { session }).toArray();
  const byKey = new Map(counters.map(row => [row.key, row.seq]));
  for (const { prefix, last } of plan.reservations) {
    const seq = byKey.get(counterNamespace + prefix);
    if (!Number.isSafeInteger(seq) || seq < last) throw new Error(`Bộ đếm ${prefix} chưa được bảo toàn.`);
  }
  if (plan.entries.length && !await db.collection('release_migrations').findOne({ _id: journalKey(plan), digest: plan.digest }, { session })) {
    throw new Error('Chưa có nhật ký hoàn tất cho bảng đối chiếu mã này.');
  }
  return { verified: plan.entries.length, catalogCount: assets.length, departments: plan.reservations.length };
}
