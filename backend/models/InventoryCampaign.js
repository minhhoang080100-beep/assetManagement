import mongoose from 'mongoose';
import { campaignReconciliationFields } from './campaignReconciliationSchema.js';

const room = new mongoose.Schema({
  department: { type: String, required: true },
  location: { type: String, required: true },
  locationId: String,
  reportId: { type: mongoose.Schema.Types.ObjectId, required: true, ref: 'InventoryAudit' },
  visitedBy: String,
  visitedAt: Date,
});

const followup = new mongoose.Schema({
  key: String,
  reportId: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryAudit' },
  department: String,
  subject: String,
  owner: { type: String, required: true },
  dueDate: { type: String, required: true },
  resolution: String,
  resolvedBy: String,
  resolvedAt: Date,
});

const schema = new mongoose.Schema({
  ...campaignReconciliationFields,
  scope: { type: String, enum: ['selected', 'company'] },
  coverage: { type: new mongoose.Schema({
    departments: [String],
    roomListReference: String,
    locations: [new mongoose.Schema({ id: { type: String, required: true }, label: { type: String, required: true } }, { _id: false })],
    exclusions: [new mongoose.Schema({
      kind: { type: String, required: true, enum: ['department', 'location'] },
      key: { type: String, required: true }, reason: { type: String, required: true },
    }, { _id: false })],
  }, { _id: false }), default: undefined },
  period: { type: String, required: true },
  title: { type: String, required: true },
  openedAt: { type: Date, required: true },
  openedBy: { type: String, required: true },
  rooms: { type: [room], required: true },
  followups: { type: [followup], default: undefined },
  closedAt: Date,
  closedBy: String,
}, { timestamps: true, optimisticConcurrency: true });

export default mongoose.model('InventoryCampaign', schema);
