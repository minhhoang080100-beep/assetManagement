import mongoose from 'mongoose';

const extensionSchema = new mongoose.Schema({
  deadline: { type: Date, required: true },
  reason: { type: String, required: true, trim: true },
  attachment: { type: String, required: true, trim: true },
  extendedBy: { type: String, required: true, trim: true },
  extendedAt: { type: Date, required: true },
}, { _id: false });

const procurementNoticeSchema = new mongoose.Schema({
  targetYear: { type: Number, required: true, min: 2020, max: 2100, unique: true, index: true },
  title: { type: String, required: true, trim: true },
  content: { type: String, required: true, trim: true },
  attachment: { type: String, required: true, trim: true },
  status: { type: String, enum: ['Nháp', 'Đã ban hành'], default: 'Nháp', index: true },
  noticeDeadline: { type: Date, required: true },
  requestDeadline: { type: Date, required: true },
  planDeadline: { type: Date, required: true },
  documentIssueDate: { type: Date },
  issuedAt: { type: Date },
  issuedBy: { type: String, trim: true },
  lateReason: { type: String, trim: true },
  requestExtension: extensionSchema,
  planExtension: extensionSchema,
  retentionUntil: { type: Date },
  archivedAt: { type: Date, index: true },
  archivedBy: { type: String, trim: true },
  archiveReason: { type: String, trim: true },
  createdBy: { type: String, required: true, trim: true },
}, { timestamps: true });

export default mongoose.model('ProcurementNotice', procurementNoticeSchema);
