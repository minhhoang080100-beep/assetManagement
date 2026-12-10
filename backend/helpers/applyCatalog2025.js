import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import Equipment from '../models/Equipment.js';
import EquipmentDepartment from '../models/EquipmentDepartment.js';
import { importedEquipmentId, normalizeEquipmentCode } from './equipmentIdentity.js';
import { allocateDepartmentEquipmentBatch } from './equipmentCodes.js';
import { getRegisteredEquipmentCodePrefix } from './equipmentCodePrefix.js';
import { VALID_EQUIPMENT_TYPES } from './constants.js';
import { verifyCatalog2025Baseline } from './catalog2025Baseline.js';

const options = { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' }, readPreference: 'primary' };
const newId = (digest, key) => importedEquipmentId(digest + '|' + key);
const assertCount = (actual, expected) => assert.equal(actual, expected, 'Catalog count differs from the approved input');

function validateInput(dataset, retain, backupReference) {
  const digest = dataset.sourceWorkbook?.digest;
  assert(/^[0-9a-f]{64}$/.test(digest) && dataset.period === 2025, 'Invalid source');
  assert(typeof backupReference === 'string' && backupReference.length > 0 && backupReference.length <= 200, 'Missing backup');
  assert(/^[0-9a-f]{24}$/.test(retain?.id) && typeof retain.code === 'string' && retain.code.length > 0, 'Invalid retained asset');
  const rows = new Map(dataset.sourceRows.map(row => [row.ref, row]));
  assertCount(rows.size, dataset.sourceRows.length);
  assertCount(rows.size, dataset.summary.sourceRowCount);
  assertCount(dataset.items.length, dataset.summary.itemCount);
  assertCount(dataset.pending.length, dataset.summary.pendingCount);
  const slots = [...dataset.items, ...dataset.pending];
  assertCount(slots.length, dataset.summary.countedPositions);
  assertCount(new Set(slots.map(r => r.sourceKey)).size, slots.length);
  const quantities = new Map();
  for (const r of slots) {
    const source = rows.get(r.sourceRef);
    assert(source && source.sheet === r.sheet && source.name === r.name, 'Source item mismatch');
    assert(Number.isInteger(r.ordinal) && r.ordinal > 0 && r.ordinal <= source.actual, 'Invalid source quantity');
    assert.equal(r.sourceKey, 'KK2025:' + r.sheet + ':' + source.row + ':' + r.ordinal, 'Invalid source key');
    quantities.set(r.sourceRef, (quantities.get(r.sourceRef) || 0) + 1);
  }
  for (const r of rows.values()) assertCount(quantities.get(r.ref) || 0, r.actual ?? 0);
  assert(dataset.pending.every(r => r.name && r.reason && !r.department && !r.proposedCode), 'Invalid pending items');
  assert(dataset.items.every(r => r.department && /^CNT-TB-[A-Z0-9]+-[A-Z0-9]+$/.test(r.prefix)
    && r.proposedCode?.startsWith(r.prefix + '-') && VALID_EQUIPMENT_TYPES.includes(r.inventoryTypeCode ?? 'TB')), 'Invalid equipment');
  assertCount(new Set(dataset.items.map(r => r.proposedCode)).size, dataset.items.length);
  return digest;
}

async function makeRecord(row, digest, date) {
  const detail = row.historical.detail;
  const values = detail?.paperCode ? { accountingCode: String(detail.paperCode).trim() } : {};
  const source = row.historical.detailRef || row.sourceRef;
  const facts = ['Nhập danh mục từ sổ kiểm kê 2025 tại ' + row.sheet + ' / ' + row.sourceDepartment
    + ' (' + source + '), đơn vị đếm ' + row.ordinal + '.'];
  if (row.historical.unit) facts.push('Đơn vị trong sổ: ' + row.historical.unit + '.');
  if (detail?.yearInUse) facts.push('Năm sử dụng ghi trong sổ: ' + detail.yearInUse + '.');
  const labels = { M: 'Còn tốt', N: 'Kém phẩm chất', O: 'Mất phẩm chất' };
  for (const [column, value] of Object.entries(detail?.qualityByColumn || {})) {
    if (value != null && labels[column]) {
      const quantity = typeof value === 'number' ? Math.round(value * 100) + '%' : value;
      facts.push('Sổ 2025, ' + labels[column] + ': ' + quantity + '.');
    }
  }
  const item = new Equipment({
    _id: newId(digest, row.sourceKey), code: row.proposedCode, name: row.name, department: row.department,
    assetProfile: { typeCode: row.inventoryTypeCode ?? 'TB', values },
    history: [{ type: 'Nhập kho', date, description: facts.join(' '), sourceId: row.sourceKey }],
    createdAt: date, updatedAt: date,
  });
  await item.validate();
  return item.toObject();
}

async function issueCodes(items, session) {
  for (const [department, rows] of Map.groupBy(items, r => r.department)) {
    const prefix = rows[0].prefix;
    assert(rows.every(row => row.prefix === prefix), 'Inconsistent department prefix');
    const departmentId = department.normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('vi');
    const custom = await EquipmentDepartment.findById(departmentId).session(session).lean();
    const builtIn = getRegisteredEquipmentCodePrefix(department);
    if (builtIn) assert.equal(builtIn, prefix, 'Built-in prefix mismatch');
    if (custom) assert.equal(custom.prefix, prefix, 'Registered prefix mismatch');
    if (!custom && !builtIn) await EquipmentDepartment.create([{ _id: departmentId, department, prefix }], { session });
    const allocated = await allocateDepartmentEquipmentBatch(department, rows.length, session);
    assert.deepEqual(allocated.codes, rows.map(row => row.proposedCode), 'Code sequence differs from the tested plan');
  }
}

async function verifyResult(db, session, dataset, digest, retain) {
  const existing = await db.collection('equipment').find({}, { session, projection: { _id: 1, code: 1, department: 1, name: 1 } }).toArray();
  assertCount(existing.length, dataset.items.length + 1);
  const byCode = new Map(existing.map(r => [r.code, r]));
  assert.equal(String(byCode.get(retain.code)?._id), retain.id, 'Missing retained equipment');
  for (const r of dataset.items) {
    const asset = byCode.get(r.proposedCode);
    assert(asset && String(asset._id) === newId(digest, r.sourceKey) && asset.department === r.department
      && asset.name === r.name.trim(), 'Registered equipment differs from source');
  }
  return { active: existing.length, issued: dataset.items.length, pending: dataset.pending.length, retained: 1 };
}

// Only the temporary maintenance process invokes this operation. All catalog changes,
// counters, department registrations, the audit event and the receipt commit together.
export async function applyCatalog2025({ dataset, baseline, backupReference, retain }) {
  const digest = validateInput(dataset, retain, backupReference);
  assert.equal(backupReference, 'sha256:' + baseline?.manifestSha256, 'Unexpected backup reference');
  const date = new Date();
  const records = await Promise.all(dataset.items.map(row => makeRecord(row, digest, date)));
  const id = 'fresh-catalog-2025-' + digest;
  const db = mongoose.connection.db;
  const session = await mongoose.startSession();
  try {
    return await session.withTransaction(async () => {
      const journal = db.collection('release_migrations');
      const receipt = await journal.findOne({ _id: id }, { session, projection: { digest: 1, retain: 1, backupReference: 1, removed: 1 } });
      if (receipt) {
        assert(receipt.digest === digest && receipt.retain?.id === retain.id && receipt.retain?.code === retain.code
          && receipt.backupReference === backupReference, 'Receipt mismatch');
        return { alreadyApplied: true, removed: receipt.removed, ...await verifyResult(db, session, dataset, digest, retain) };
      }
      await verifyCatalog2025Baseline(db, session, baseline);
      const equipment = db.collection('equipment');
      const prior = await equipment.find({}, { session, projection: {
        _id: 1, code: 1, legacyCode: 1, importedCode: 1, purchaseYear: 1, workflowReservation: 1,
      } }).toArray();
      assert(prior.every(r => !r.workflowReservation), 'Asset has an open workflow');
      const newer = prior.filter(r => r.purchaseYear > dataset.period);
      assert(newer.length === 1 && String(newer[0]._id) === retain.id && newer[0].code === retain.code, 'Retained asset changed');
      const previousTags = new Set(prior.flatMap(r => [r.code, r.legacyCode, r.importedCode].filter(Boolean).map(normalizeEquipmentCode)));
      assert(records.every(r => !previousTags.has(normalizeEquipmentCode(r.code))), 'New code reuses an old tag');
      await issueCodes(dataset.items, session);
      const discard = prior.filter(r => String(r._id) !== retain.id).map(r => r._id);
      const removed = (await equipment.deleteMany({ _id: { $in: discard } }, { session })).deletedCount;
      assertCount(removed, discard.length);
      assertCount((await equipment.insertMany(records, { session })).insertedCount, records.length);
      await journal.insertOne({
        _id: id, kind: 'catalog-replacement', period: dataset.period, digest, backupReference, retain, removed,
        at: date, activeNew: records.length, pending: dataset.pending, rows: dataset.sourceRows,
        newEquipment: dataset.items.map(r => ({ ...r, _id: newId(digest, r.sourceKey) })), source: dataset.sourceWorkbook,
      }, { session });
      await db.collection('auditlogs').insertOne({
        eventId: id, action: 'THAY DANH MỤC', entity: 'Thiết bị', entityId: id, user: 'catalog-migration',
        details: 'Nhập sổ kiểm kê 2025. Đã cấp ' + records.length + ' mã, giữ 1 hồ sơ phát sinh sau kỳ kiểm kê và ghi '
          + dataset.pending.length + ' đơn vị chờ xác minh phòng.', createdAt: date, updatedAt: date,
      }, { session });
      return { alreadyApplied: false, removed, ...await verifyResult(db, session, dataset, digest, retain) };
    }, options);
  } finally {
    await session.endSession();
  }
}
