import mongoose from 'mongoose';

const schema = new mongoose.Schema({
  department: { type: String, required: true },
  reportedBy: { type: String, required: true },
  equipmentName: { type: String, required: true },
  location: { type: String, required: true },
  reason: { type: String, required: true },
  quantity: { type: Number, required: true, min: 1 },
  review: String,
  technicalOpinion: String,
  outcome: String,
  reviewedBy: String,
  reviewedAt: Date,
  disposalIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'DisposalRequest' }],
}, { timestamps: true, optimisticConcurrency: true });

export default mongoose.model('DisposalObservation', schema);
