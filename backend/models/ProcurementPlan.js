import mongoose from 'mongoose';

const planItemSchema = new mongoose.Schema({
  sourceProcurementId: { type: mongoose.Schema.Types.ObjectId, ref: 'ProcurementRequest' },
  name: { type: String, required: true, trim: true },
  unit: { type: String, trim: true, default: 'Cái' },
  quantity: { type: Number, required: true, min: 1 },
  specs: { type: String, trim: true },
  department: { type: String, required: true, trim: true },
  estimatedPrice: { type: Number, required: true, min: 0 },
}, { _id: false });

const rejectionTraceSchema = new mongoose.Schema({
  reason: { type: String, required: true, trim: true },
  rejectedBy: { type: String, required: true, trim: true },
  rejectedDate: { type: Date, required: true },
}, { _id: false });

const procurementPlanSchema = new mongoose.Schema({
  title: { type: String, required: true, trim: true },
  period: { type: String, required: true, trim: true },
  planType: { type: String, enum: ['Định kỳ', 'Đột xuất'], default: 'Đột xuất' },
  targetYear: { type: Number, min: 2020, max: 2100, index: true },
  planningDeadline: { type: Date },
  procurementNoticeId: { type: mongoose.Schema.Types.ObjectId, ref: 'ProcurementNotice', index: true },
  createdBy: { type: String, trim: true },
  sourceProcurements: [{ type: mongoose.Schema.Types.ObjectId, ref: 'ProcurementRequest' }],
  items: [planItemSchema],
  totalEstimatedCost: { type: Number, default: 0, min: 0 },
  budgetSource: { type: String, trim: true },
  reviewBasis: { type: String, trim: true },
  note: { type: String, trim: true },
  dueDate: { type: Date },
  status: { type: String, enum: ['Đang lập', 'Chờ duyệt', 'TGĐ phê duyệt', 'Từ chối'], default: 'Đang lập' },
  approvedBy: { type: String, trim: true },
  approvedDate: { type: Date },
  rejectionReason: { type: String, trim: true },
  rejectedBy: { type: String, trim: true },
  rejectedDate: { type: Date },
  rejectionHistory: [rejectionTraceSchema],
  lateSubmission: {
    reason: { type: String, trim: true },
    submittedBy: { type: String, trim: true },
    submittedAt: { type: Date },
    deadline: { type: Date },
  },
  retentionUntil: { type: Date },
  archivedAt: { type: Date, index: true },
  archivedBy: { type: String, trim: true },
  archiveReason: { type: String, trim: true },
}, { timestamps: true });

export default mongoose.model('ProcurementPlan', procurementPlanSchema);
