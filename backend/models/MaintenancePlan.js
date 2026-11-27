import mongoose from 'mongoose';
import { CLOSED_MAINTENANCE_ITEMS, MAINTENANCE_CLOSED_WITH_REPAIR } from '../helpers/maintenanceStatus.js';

const maintenanceItemSchema = new mongoose.Schema({
  // Route validation requires equipmentId on new/edited plans. Optional in the
  // model so legacy free-text plans remain readable and can be migrated.
  equipmentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Equipment' },
  equipmentCode: { type: String, required: true, trim: true },
  equipmentName: { type: String, required: true, trim: true },
  department: { type: String, trim: true },
  content: { type: String, required: true, trim: true },
  scheduledDate: { type: Date },
  manufacturerRecommendation: { type: String, trim: true },
  status: { type: String, enum: ['Chưa thực hiện', ...CLOSED_MAINTENANCE_ITEMS], default: 'Chưa thực hiện' },
  result: { type: String, trim: true },
  performedBy: { type: String, trim: true },
  completedDate: { type: Date },
  note: { type: String, trim: true },
  inspection: {
    testResult: { type: String, enum: ['Không đạt', 'Chưa thể chạy thử'] },
    testedBy: { type: String, trim: true },
  },
  acceptance: {
    testedBy: { type: String, trim: true },
    receiverName: { type: String, trim: true },
    technicalCondition: { type: String, trim: true },
    testResult: { type: String, enum: ['Đạt', 'Không đạt'] },
    acceptanceNote: { type: String, trim: true },
    acceptanceDate: { type: Date },
    attachment: { type: String, trim: true },
  },
  requiresRepair: { type: Boolean, default: false },
  repairRequestId: { type: mongoose.Schema.Types.ObjectId, ref: 'RepairRequest' },
  repairRequestCode: { type: String, trim: true },
  repairIssue: { type: String, trim: true },
  repairRequestType: { type: String, enum: ['Sửa chữa', 'Thay thế linh kiện'] },
  historyUpdatedAt: { type: Date },
  historyUpdatedWithinSla: { type: Boolean },
});

const rejectionTraceSchema = new mongoose.Schema({
  reason: { type: String, required: true, trim: true },
  rejectedBy: { type: String, required: true, trim: true },
  rejectedDate: { type: Date, required: true },
}, { _id: false });

const maintenancePlanSchema = new mongoose.Schema({
  title: { type: String, required: true, trim: true },
  period: { type: String, trim: true },
  planYear: { type: Number, min: 2020, max: 2100 },
  estimatedBudget: { type: Number, min: 0 },
  budgetSource: { type: String, trim: true },
  latePlanningReason: { type: String, trim: true },
  department: { type: String, trim: true, index: true },
  createdBy: { type: String, trim: true },
  items: [maintenanceItemSchema],
  dueDate: { type: Date },
  status: { type: String, enum: ['Đang lập', 'Chờ duyệt', 'TGĐ phê duyệt', 'Từ chối', 'Đã thực hiện', MAINTENANCE_CLOSED_WITH_REPAIR], default: 'Đang lập' },
  approvedBy: { type: String, trim: true },
  approvedDate: { type: Date },
  rejectionReason: { type: String, trim: true },
  rejectedBy: { type: String, trim: true },
  rejectedDate: { type: Date },
  rejectionHistory: [rejectionTraceSchema],
  notification: {
    noticeDate: { type: Date },
    attachment: { type: String, trim: true },
    note: { type: String, trim: true },
    createdBy: { type: String, trim: true },
    createdAt: { type: Date },
  },
  retentionUntil: { type: Date },
  archivedAt: { type: Date, index: true },
  archivedBy: { type: String, trim: true },
  archiveReason: { type: String, trim: true },
}, { timestamps: true });

export default mongoose.model('MaintenancePlan', maintenancePlanSchema);
