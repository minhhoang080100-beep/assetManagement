import { Router } from 'express';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { forbid, isHcth, requireHcth } from '../helpers/accessControl.js';
import { inventoryDepartments } from '../helpers/inventoryDepartments.js';
import { lockInventoryActor } from '../helpers/inventoryAccess.js';
import { inventoryCreationIdentity, normalizedInventoryPeriod } from '../helpers/inventoryCreation.js';
import { inventorySnapshotFields, inventorySnapshotItem } from '../helpers/inventoryResults.js';
import { campaignExceptions } from '../helpers/inventoryCampaign.js';
import { assertCompanyCoverage } from '../helpers/campaignCoverage.js';
import { assertCampaignMovementReview } from '../helpers/campaignMovementReview.js';
import { companyDay } from '../helpers/assetMovement.js';
import { locationId, locationAtDay, resolveAssetLocation } from '../helpers/assetLocation.js';
import { withTransactionalAudit } from '../helpers/transactionalAudit.js';
import Equipment from '../models/Equipment.js';
import AssetLocation from '../models/AssetLocation.js';
import InventoryCampaign from '../models/InventoryCampaign.js';
import InventoryAudit from '../models/InventoryAudit.js';

const router = Router();
const label = z.string().trim().min(1).max(300);
const room = z.object({ department: label, location: z.string().trim().min(1).max(500), locationId: locationId.optional() }).strict();
const exclusion = z.object({ kind: z.enum(['department', 'location']), key: label, reason: z.string().trim().min(1).max(1000) }).strict();
const create = z.object({ title: label, period: label.max(100), rooms: z.array(room).min(1).max(400),
  scope: z.enum(['selected', 'company']).default('selected'), exclusions: z.array(exclusion).max(1000).default([]),
  roomListReference: label.min(5).optional(),
}).strict().refine(input => input.scope === 'company' || !input.exclusions.length && !input.roomListReference,
  'Chỉ kỳ toàn Công ty mới ghi danh mục loại trừ và căn cứ danh sách phòng.');
const close = z.object({ owner: label.optional(), dueDate: z.iso.date().optional(), basis: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  assignments: z.array(z.object({ key: label, owner: label, dueDate: z.iso.date() }).strict()).max(5000).optional() }).strict();
const resolution = z.object({ resolution: label.max(1500) }).strict();
const conflict = message => Object.assign(new Error(message), { statusCode: 409 });
const signedBasis = reports => createHash('sha256').update(JSON.stringify(reports.map(r => String(r._id) + '/' + (r.revision ?? 0)).sort())).digest('hex');

router.use(authMiddleware);
router.get('/', async (req, res) => {
  if (!isHcth(req.user) && req.user.role !== 'DIRECTOR') return forbid(res);
  res.json(await InventoryCampaign.find({}).sort({ openedAt: -1 }).lean());
});
router.get('/:id/close-preview', async (req, res) => {
  if (!isHcth(req.user) && req.user.role !== 'DIRECTOR') return forbid(res);
  const campaign = await InventoryCampaign.findById(req.params.id).lean();
  if (!campaign) return res.status(404).json({ message: 'Không tìm thấy kỳ kiểm kê.' });
  const ids = [...new Set(campaign.rooms.map(room => String(room.reportId)))];
  const reports = await InventoryAudit.find({ _id: { $in: ids }, campaignId: campaign._id, status: 'Hoàn tất' }).lean();
  if (reports.length !== ids.length) throw conflict('Cần chốt tất cả biên bản trước khi lập danh sách chênh lệch cuối kỳ.');
  if (campaign.closedAt) {
    const issues = (campaign.followups ?? []).map(({ key, reportId, department, subject }) => ({ key, reportId, department, subject }));
    return res.json({ issues, basis: signedBasis(reports) });
  }
  if (campaign.scope === 'company') assertCompanyCoverage(campaign.coverage, campaign.rooms);
  res.json({ ...campaignExceptions(reports), basis: signedBasis(reports) });
});

router.post('/', requireHcth, validateBody(create), async (req, res) => {
  const { period, title, scope, exclusions, rooms: requested } = req.body;
  const key = value => normalizedInventoryPeriod(value);
  const id = createHash('sha256').update('inventory-campaign/' + key(period)).digest('hex').slice(0, 24);
  const departments = [...new Set(requested.map(r => r.department))];
  const saved = await withTransactionalAudit(async ({ session, audit }) => {
    await lockInventoryActor(req.user, session);
    if (await InventoryCampaign.exists({ _id: id }).session(session)) throw conflict('Kỳ này đã được mở. Vui lòng tải lại danh sách.');
    const assets = await Equipment.find({ ...(scope === 'selected' && { department: { $in: departments } }), archivedAt: null, status: { $ne: 'Thanh lý' } })
      .select(inventorySnapshotFields).sort({ code: 1 }).session(session).lean();
    const openedAt = new Date();
    const rooms = [];
    for (const r of requested) {
      const registered = r.locationId && await resolveAssetLocation(r.locationId, companyDay(openedAt), session);
      rooms.push({ ...r, location: registered ? registered.label : r.location });
    }
    if (new Set(rooms.map(r => key(r.location))).size !== rooms.length) {
      throw conflict('Mỗi vị trí vật lý chỉ được xuất hiện một lần. Ghi cả tên cơ sở khi các phòng trùng tên.');
    }
    const known = await inventoryDepartments(assets.map(eq => eq.department), session);
    let coverage;
    if (scope === 'company') {
      const directory = await AssetLocation.find({}).session(session).lean();
      const locations = directory.map(doc => locationAtDay(doc, companyDay(openedAt))).filter(site => site?.active)
        .map(({ id, label }) => ({ id, label })).sort((a, b) => a.label.localeCompare(b.label, 'vi') || a.id.localeCompare(b.id));
      coverage = { departments: [...known].sort((a, b) => a.localeCompare(b, 'vi')), locations, exclusions,
        ...(req.body.roomListReference && { roomListReference: req.body.roomListReference }) };
      assertCompanyCoverage(coverage, rooms);
    }
    const reports = departments.map(department => {
      const items = assets.filter(eq => eq.department === department).map(inventorySnapshotItem);
      if (!known.has(department)) throw conflict('Đơn vị chưa có trong danh mục: ' + department);
      const identity = inventoryCreationIdentity(department, period);
      return { _id: identity.id, creationKey: identity.digest, creationScope: 'department', campaignId: id, title,
        period, department, createdBy: req.user.username, inventoryVersion: 2, inventoryMode: 'quantity', fieldWorkflow: true,
        fieldLocations: rooms.filter(r => r.department === department).map(r => r.location), items, extras: [] };
    });
    const existing = await InventoryAudit.find({ department: { $in: departments }, $or: [{ creationScope: 'department' }, { creationScope: null }] })
      .select('period department').session(session).lean();
    if (existing.some(row => key(row.period) === key(period))) throw conflict('Đã có biên bản đơn vị trong kỳ này. Chọn mã kỳ mới để các phòng dùng cùng một mốc danh mục.');
    await InventoryAudit.insertMany(reports, { session, ordered: true });
    const ids = new Map(reports.map(report => [report.department, report._id]));
    const campaign = new InventoryCampaign({ _id: id, period, title, scope, coverage, openedAt, openedBy: req.user.username,
      rooms: rooms.map(entry => ({ ...entry, reportId: ids.get(entry.department) })) });
    await campaign.save({ session });
    await audit({ action: 'TẠO MỚI', entity: 'Kỳ kiểm kê', entityId: id, user: req.user.username,
      details: title + ' · ' + (scope === 'company' ? 'Toàn Công ty' : 'Theo phạm vi đã chọn') + ' · ' + rooms.length + ' vị trí · ' + departments.length + ' biên bản' });
    return campaign;
  });
  res.status(201).json(saved);
});

async function updateCampaign(req, res, change) {
  const result = await withTransactionalAudit(async ({ session, audit }) => {
    await lockInventoryActor(req.user, session);
    const campaign = await InventoryCampaign.findById(req.params.id).session(session);
    if (!campaign) throw Object.assign(new Error('Không tìm thấy kỳ kiểm kê.'), { statusCode: 404 });
    const details = await change(campaign, session);
    await campaign.save({ session });
    await audit({ action: 'CẬP NHẬT', entity: 'Kỳ kiểm kê', entityId: String(campaign._id), user: req.user.username, details });
    return campaign;
  });
  return res.json(result);
}

router.post('/:id/rooms/:roomId/visit', requireHcth, (req, res) => updateCampaign(req, res, async campaign => {
  const entry = campaign.rooms.id(req.params.roomId);
  if (!entry || campaign.closedAt || entry.visitedAt) throw conflict('Vị trí đã được xác nhận, không thuộc kỳ hoặc kỳ đã chốt.');
  entry.visitedAt = new Date();
  entry.visitedBy = req.user.username;
  return 'Xác nhận đã đi kiểm tại ' + entry.location;
}));

router.post('/:id/close', requireHcth, validateBody(close), (req, res) => updateCampaign(req, res, async (campaign, session) => {
  if (campaign.closedAt) throw conflict('Kỳ này đã chốt.');
  if (campaign.scope === 'company') assertCompanyCoverage(campaign.coverage, campaign.rooms);
  const ids = [...new Set(campaign.rooms.map(r => String(r.reportId)))];
  const reports = await InventoryAudit.find({ _id: { $in: ids }, campaignId: campaign._id }).session(session).lean();
  const byId = new Map(reports.map(report => [String(report._id), report]));
  for (const place of campaign.rooms) {
    const visit = byId.get(String(place.reportId))?.roomVisits?.find(v => v.location === place.location);
    if (!place.visitedAt && visit) {
      place.visitedAt = visit.checkedAt;
      place.visitedBy = visit.checkedBy;
    }
  }
  if (campaign.rooms.some(place => !place.visitedAt)) throw conflict('Cần xác nhận đã đi hết các vị trí trong kỳ.');
  if (reports.length !== ids.length || reports.some(r => r.status !== 'Hoàn tất')) throw conflict('Cần chốt tất cả biên bản thuộc phạm vi kỳ.');
  if (req.body.basis && req.body.basis !== signedBasis(reports)) throw conflict('Biên bản dùng để chốt kỳ vừa thay đổi. Hãy đối chiếu danh sách mới.');
  await assertCampaignMovementReview(campaign, reports, session);
  const { issues, duplicateCode } = campaignExceptions(reports);
  if (duplicateCode) throw conflict('Mã được ghi nhận có mặt ở nhiều biên bản: ' + duplicateCode);
  const { owner, dueDate, assignments = [] } = req.body;
  const byKey = new Map(assignments.map(a => [a.key, a]));
  const keys = new Set(issues.map(i => i.key));
  if (byKey.size !== assignments.length || assignments.some(a => !keys.has(a.key))) throw conflict('Danh sách chênh lệch vừa thay đổi. Hãy mở lại trước khi phân công.');
  campaign.followups = issues.map(issue => {
    const assigned = byKey.get(issue.key) ?? { owner, dueDate };
    if (!assigned.owner || !assigned.dueDate || assigned.dueDate < companyDay()) throw conflict('Còn thiết bị cần xác minh, dòng thiếu số sổ hoặc chênh lệch số lượng. HCTH cần ghi đầu mối và hạn xử lý từ hôm nay.');
    return { ...issue, owner: assigned.owner, dueDate: assigned.dueDate };
  });
  campaign.closedAt = new Date();
  campaign.closedBy = req.user.username;
  return 'Chốt kỳ ' + campaign.period + ' · ' + issues.length + ' dòng giao đối chiếu';
}));

router.post('/:id/followups/:followupId/resolve', requireHcth, validateBody(resolution), (req, res) => updateCampaign(req, res, async campaign => {
  const entry = campaign.followups?.id(req.params.followupId);
  if (!campaign.closedAt || !entry || entry.resolvedAt) throw conflict('Không tìm thấy việc còn chờ xử lý của kỳ đã chốt.');
  entry.resolution = req.body.resolution;
  entry.resolvedBy = req.user.username;
  entry.resolvedAt = new Date();
  return 'Đối chiếu ' + entry.department + ' · ' + entry.subject + ' · ' + entry.resolution;
}));

export default router;
