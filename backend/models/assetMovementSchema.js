import mongoose from 'mongoose';

const actor = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, required: true },
  username: { type: String, required: true },
  department: { type: String, required: true },
}, { _id: false });

const movement = new mongoose.Schema({
  kind: { type: String, enum: ['loan', 'return', 'transfer'], required: true },
  status: { type: String, enum: ['pending', 'received', 'cancelled'], required: true },
  fromDepartment: { type: String, required: true },
  toDepartment: { type: String, required: true },
  effectiveOn: { type: String, required: true },
  dueOn: String,
  reference: { type: String, required: true },
  note: String,
  createdBy: { type: actor, required: true },
  recordedAt: { type: Date, required: true },
  decidedBy: actor,
  decidedAt: Date,
  decisionNote: String,
  loanId: mongoose.Schema.Types.ObjectId,
  batchId: String,
  batchPurpose: { type: String, enum: ['transfer', 'merger'] },
});

// Movement evidence is served by the party-scoped endpoint. Never include an
// asset's complete transfer history in normal department catalog responses.
export const assetMovementFields = {
  assetMovements: { type: [movement], default: undefined, select: false },
  movementRevision: { type: Number, min: 0, select: false },
};
