import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { z } from 'zod';
import { TRANSACTION_OPTIONS } from './transaction.js';

const text = z.string().trim().min(1);
const percent = z.number().min(0).max(100).nullable();
const site = z.enum(['CL', 'BT']);
const datasetSchema = z.object({
  period: z.literal(2026),
  sources: z.array(z.object({ name: text, digest: z.string().regex(/^[a-f0-9]{64}$/) }).strict()).min(1),
  records: z.array(z.object({
    equipmentId: z.string().regex(/^[0-9a-f]{24}$/), code: text, name: text, department: text, site,
    previousPercent: percent, suggestedPercent: percent, sourcePercent: percent,
    basis: z.enum(['purchased', 'individual', 'group', 'unresolved']),
    sourceRef: z.string(), source2026Ref: z.string().nullable().optional(), note: z.string(), needsReview: z.boolean(),
    holdSuggestion: z.boolean().optional(),
  }).strict()).min(1),
  exceptions: z.array(z.object({ site, sourceRef: text, name: text, note: text }).strict()),
}).strict();

export const conditionRegisterReceiptId = 'inventory-condition-drafts:2026:CL-BT';
const receiptId = conditionRegisterReceiptId;
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const scope = { archivedAt: null, department: /^(?:Cửa Lò|Bến Thủy)\s*-/ };
export const equipmentDraftId = id => new mongoose.Types.ObjectId(digest([receiptId, 'equipment', String(id)]).slice(0, 24));

// Extend an existing annual register in the same transaction that creates the asset.
// A new registration of an older asset has no evidenced previous-year percentage.
export async function registerAdditionsFor2026(equipments, session, at = new Date()) {
  if (new Date(at.getTime() + 7 * 3600000).getUTCFullYear() !== 2026) return;
  const sites = { 'cửa lò': 'CL', cl: 'CL', 'bến thủy': 'BT', bt: 'BT' };
  const entries = [];
  for (const asset of equipments) {
    const owner = asset.department?.split(/[-–—]/u, 1)[0].normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('vi');
    if (!Object.hasOwn(sites, owner)) continue;
    const purchased = asset.purchaseYear === 2026;
    entries.push({ _id: equipmentDraftId(asset._id), kind: 'equipment', period: 2026, equipmentId: asset._id,
      site: sites[owner], department: asset.department, code: asset.code, name: asset.name,
      previousPercent: null, suggestedPercent: purchased ? 100 : null, sourcePercent: null,
      basis: purchased ? 'purchased' : 'unresolved', sourceRef: 'Đăng ký thiết bị trong danh mục',
      note: '', needsReview: !purchased, holdSuggestion: false, manualPercent: null,
      omitPercent: false, reviewNote: '', revision: 0 });
  }
  if (!entries.length) return;
  const db = mongoose.connection.db;
  const initialized = await db.collection('release_migrations').findOne({ _id: receiptId }, { projection: { _id: 1 }, session });
  if (initialized) await db.collection('inventoryconditiondrafts').insertMany(entries, { session });
}

export function prepareConditionDrafts(input) {
  const data = datasetSchema.parse(input);
  assert.equal(new Set(data.records.map(row => row.equipmentId)).size, data.records.length, 'Repeated asset');
  const docs = [];
  for (const row of data.records) {
    assert.ok(row.department.startsWith(row.site === 'CL' ? 'Cửa Lò -' : 'Bến Thủy -'));
    const prior = row.previousPercent;
    assert.ok(row.basis === 'purchased' || (row.basis === 'unresolved') === (prior === null));
    const estimate = row.basis === 'purchased' ? 100 : prior === null ? null : Math.max(0, +(prior - 10).toFixed(6));
    assert.equal(row.suggestedPercent, estimate, 'Estimate inconsistent with the source rule');
    if (row.sourcePercent != null) assert.ok(row.source2026Ref);
    if (estimate === null && row.sourcePercent === null) assert.ok(row.needsReview);
    const _id = equipmentDraftId(row.equipmentId);
    docs.push({ ...row, _id, kind: 'equipment', period: data.period, equipmentId: new mongoose.Types.ObjectId(row.equipmentId),
      revision: 0, manualPercent: null, omitPercent: false, reviewNote: '' });
  }
  for (const row of data.exceptions) {
    const _id = new mongoose.Types.ObjectId(digest([receiptId, 'exception', row.site, row.sourceRef, row.name, row.note]).slice(0, 24));
    docs.push({ ...row, _id, kind: 'exception', period: data.period });
  }
  assert.equal(new Set(docs.map(row => String(row._id))).size, docs.length, 'Duplicate draft row');
  return { data, docs, hash: digest(data) };
}

export async function importConditionDrafts({ dataset }) {
  const { data, docs, hash } = prepareConditionDrafts(dataset);
  const db = mongoose.connection.db;
  const drafts = db.collection('inventoryconditiondrafts');
  const journal = db.collection('release_migrations');
  const session = await mongoose.startSession();
  try {
    return await session.withTransaction(async () => {
      const done = await journal.findOne({ _id: receiptId }, { session });
      if (done) {
        assert.equal(done.hash, hash, 'Different input already registered');
        assert.equal(await drafts.countDocuments({ _id: { $in: docs.map(row => row._id) } }, { session }), docs.length);
        return { alreadyApplied: true, existing: data.records.length, pending: data.exceptions.length };
      }
      assert.equal(await drafts.countDocuments({ period: data.period }, { session }), 0);
      const assets = await db.collection('equipment').find(scope,
        { projection: { code: 1, name: 1, department: 1, purchaseYear: 1 }, session }).toArray();
      const current = new Map(assets.map(asset => [String(asset._id), asset]));
      assert.equal(current.size, data.records.length, 'Site catalogue changed');
      for (const row of data.records) {
        const asset = current.get(row.equipmentId);
        assert.ok(asset && asset.code === row.code && asset.name === row.name && asset.department === row.department);
        assert.equal(asset.purchaseYear === data.period, row.basis === 'purchased');
      }
      const at = new Date();
      await drafts.insertMany(docs, { session });
      await journal.insertOne({ _id: receiptId, kind: 'inventory-condition-drafts', period: data.period, hash,
        sources: data.sources, records: data.records.length, exceptions: data.exceptions.length, at }, { session });
      await db.collection('auditlogs').insertOne({ eventId: receiptId, action: 'LẬP BẢNG RÀ SOÁT', entity: 'Kiểm kê',
        entityId: receiptId, user: 'inventory-import', details: 'Lập bảng tình trạng dự kiến Cửa Lò và Bến Thủy năm 2026.',
        createdAt: at, updatedAt: at }, { session });
      return { issued: data.records.length, pending: data.exceptions.length };
    }, TRANSACTION_OPTIONS);
  } finally { await session.endSession(); }
}
