import mongoose from 'mongoose';
import { inventoryCustodySchema } from './inventoryCustodySchema.js';

const disposalRequestSchema = new mongoose.Schema({
  equipmentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Equipment', index: true },
  // Present only while a request is pending/approved. The sparse unique index
  // prevents two active disposal workflows for the same asset.
  activeEquipmentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Equipment' },
  equipmentCode: { type: String, required: true, trim: true, index: true },
  equipmentName: { type: String, required: true, trim: true },
  department: { type: String, required: true, trim: true, index: true },
  reason: { type: String, required: true, trim: true },
  requestedBy: { type: String, trim: true },
  requestedDate: { type: Date, default: Date.now },
  observationId: { type: mongoose.Schema.Types.ObjectId, ref: 'DisposalObservation' },
  inspection: { finding: String, technicalOpinion: String, inspectedBy: String, inspectedAt: Date },
  decisionReference: String,
  execution: {
    method: { type: String, enum: ['Bàn giao thu hồi', 'Tiêu hủy'] },
    reference: String, recipient: String, performedOn: String,
  },
  writeOff: { reference: String, effectiveOn: String, recordedBy: String, recordedAt: Date },
  status: { type: String, enum: ['Chờ duyệt', 'TGĐ phê duyệt', 'Từ chối', 'Đã thanh lý'], default: 'Chờ duyệt' },
  approvedBy: { type: String, trim: true },
  approvedDate: { type: Date },
  rejectionReason: { type: String, trim: true },
  rejectedBy: { type: String, trim: true },
  rejectedDate: { type: Date },
  completedBy: { type: String, trim: true },
  completedDate: { type: Date },
  retentionUntil: Date,
  custody: inventoryCustodySchema,
  note: { type: String, trim: true },
}, { timestamps: true });

disposalRequestSchema.index(
  { activeEquipmentId: 1 },
  { unique: true, sparse: true, name: 'unique_active_disposal_per_equipment' },
);

export default mongoose.model('DisposalRequest', disposalRequestSchema);
