import mongoose from 'mongoose';

const { Schema } = mongoose;
const observation = {
  equipmentName: { type: String, required: true },
  source: { type: String, required: true }, observedOn: { type: String, required: true },
  values: { type: Map, of: String, default: () => ({}) }, photos: [String],
  submittedBy: { type: String, required: true }, submittedById: { type: Schema.Types.ObjectId, required: true },
  submittedByName: { type: String, required: true }, submittedDepartment: { type: String, required: true },
};
const review = {
  reviewNote: String, reviewedBy: String, reviewedById: Schema.Types.ObjectId,
  reviewedAt: Date, acceptedFields: [String], acceptedPhotos: [String],
};
const statuses = ['PENDING', 'NEEDS_INFO', 'ACCEPTED', 'DISMISSED'];
const historyEntry = new Schema({
  ...observation, ...review, recordedAt: { type: Date, required: true },
  revision: Number, status: { type: String, enum: statuses, required: true },
}, { _id: false, minimize: false });

const schema = new Schema({
  ...observation, ...review,
  equipmentId: Schema.Types.ObjectId, equipmentCode: String, department: { type: String, required: true },
  resolvedEquipmentId: Schema.Types.ObjectId, resolvedEquipmentCode: String,
  status: { type: String, enum: statuses, required: true, default: 'PENDING' },
  revision: { type: Number, default: 0, min: 0 }, history: [historyEntry],
  createFingerprint: { type: String, required: true, select: false },
}, { timestamps: true, versionKey: false, minimize: false });

export default mongoose.model('EquipmentSupplement', schema);
