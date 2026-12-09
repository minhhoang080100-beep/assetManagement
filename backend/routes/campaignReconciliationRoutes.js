import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { isHcth, forbid, requireHcth } from '../helpers/accessControl.js';
import { lockInventoryActor } from '../helpers/inventoryAccess.js';
import { withTransactionalAudit } from '../helpers/transactionalAudit.js';
import { movementError } from '../helpers/assetMovement.js';
import {
  addReconciliationSchema, voidReconciliationSchema, movementNoticeSchema, reviewMovementSchema,
  buildReconciliation, signedGroupLocations, reconciliationTotals,
} from '../helpers/campaignReconciliation.js';
import { movementCases } from '../helpers/campaignMovementReview.js';
import InventoryCampaign from '../models/InventoryCampaign.js';
import InventoryAudit from '../models/InventoryAudit.js';

const router = Router({ mergeParams: true });
router.use(authMiddleware);

async function load(id, session) {
  if (!/^[a-f0-9]{24}$/i.test(id)) throw movementError(400, 'Mã kỳ kiểm kê không hợp lệ.');
  const campaign = await InventoryCampaign.findById(id).session(session || null);
  if (!campaign) throw movementError(404, 'Không tìm thấy kỳ kiểm kê.');
  const reports = await InventoryAudit.find({ campaignId: campaign._id, _id: { $in: campaign.rooms.map(r => r.reportId) } })
    .select('campaignId department items quantityLines status productCounts roomProductCounts inventoryMode').session(session || null).lean();
  const options = signedGroupLocations(campaign, reports);
  const cases = await movementCases(campaign, reports, session);
  const allSigned = reports.length === new Set(campaign.rooms.map(r => String(r.reportId))).size && reports.every(r => r.status === 'Hoàn tất');
  return { campaign, options, cases, allSigned };
}

function view({ campaign, options, cases, allSigned }) {
  const doc = campaign.toObject();
  return {
    revision: doc.reconciliationRevision || 0, cutoff: doc.openedAt,
    options, allSigned, late: doc.lateMovementNotices || [], entries: doc.reconciliations || [], totals: reconciliationTotals(doc.reconciliations || []),
    cases: cases.map(row => ({ key: row.key, description: row.description, review: doc.movementReviews?.find(r => r.key === row.key && r.fingerprint === row.fingerprint) })),
  };
}

router.get('/', async (req, res) => {
  if (!isHcth(req.user) && req.user.role !== 'DIRECTOR') return forbid(res);
  res.json(view(await load(req.params.campaignId)));
});

function update(path, schema, work) {
  router.post(path, requireHcth, validateBody(schema), async (req, res) => {
    const saved = await withTransactionalAudit(async ({ session, audit }) => {
      await lockInventoryActor(req.user, session);
      const data = await load(req.params.campaignId, session);
      const { campaign } = data;
      if (campaign.closedAt || (campaign.reconciliationRevision || 0) !== req.body.revision) throw movementError(409, 'Kỳ đã chốt hoặc dữ liệu đối chiếu vừa thay đổi.');
      const details = work(data, req);
      campaign.reconciliationRevision = (campaign.reconciliationRevision || 0) + 1;
      await campaign.save({ session });
      await audit({ action: 'CẬP NHẬT', entity: 'Đối chiếu biến động kiểm kê', entityId: String(campaign._id), user: req.user.username, details });
      return view(data);
    });
    res.json(saved);
  });
}

update('/notices', movementNoticeSchema, ({ campaign, cases }, req) => {
  if (!campaign.movementNotices) campaign.movementNotices = [];
  campaign.movementNotices.push({ description: req.body.description, recordedAt: new Date(), recordedBy: req.user.username });
  cases.push({ key: String(campaign.movementNotices.at(-1)._id), description: req.body.description });
  return 'Báo biến động · ' + req.body.description;
});

update('/entries', addReconciliationSchema, ({ campaign, options, cases }, req) => {
  if (!cases.some(row => row.key === req.body.caseKey)) throw movementError(409, 'Biến động chưa được ghi nhận hoặc tập mã liên quan vừa thay đổi.');
  const entry = buildReconciliation(campaign, options, req.body, req.user);
  if (!campaign.reconciliations) campaign.reconciliations = [];
  campaign.reconciliations.push(entry);
  campaign.movementReviews = (campaign.movementReviews || []).filter(row => row.key !== entry.caseKey);
  return 'Quy về mốc · ' + entry.reference + ' · ' + entry.line + ' · ' + entry.quantity;
});

update('/entries/:entryId/void', voidReconciliationSchema, ({ campaign }, req) => {
  const row = campaign.reconciliations?.id(req.params.entryId);
  if (!row || row.voidedAt) throw movementError(409, 'Không còn dòng điều chỉnh đang áp dụng.');
  row.voidedAt = new Date(); row.voidedBy = req.user.username; row.voidReason = req.body.reason;
  reconciliationTotals(campaign.reconciliations);
  campaign.movementReviews = (campaign.movementReviews || []).filter(review => review.key !== row.caseKey);
  return 'Hủy điều chỉnh · ' + row.reference + ' · ' + req.body.reason;
});

update('/reviews', reviewMovementSchema, ({ campaign, cases, allSigned }, req) => {
  const { caseKey, outcome, evidence } = req.body;
  const entry = cases.find(row => row.key === caseKey);
  if (!allSigned || !entry) throw movementError(409, 'Cần chốt các biên bản trong kỳ trước khi kết luận biến động.');
  const adjusted = campaign.reconciliations?.some(row => row.caseKey === caseKey && !row.voidedAt);
  if ((outcome === 'adjusted') !== Boolean(adjusted)) throw movementError(409, 'Kết luận phải phù hợp với các dòng điều chỉnh đang áp dụng.');
  campaign.movementReviews = [...(campaign.movementReviews || []).filter(review => review.key !== caseKey),
    { key: caseKey, fingerprint: entry.fingerprint, outcome, evidence, actor: req.user.username, at: new Date() }];
  return 'HCTH xác nhận biến động · ' + caseKey + ' · ' + evidence;
});

export default router;
