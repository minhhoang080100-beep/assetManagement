import mongoose from 'mongoose';

const countedGroup = new mongoose.Schema({
  key: String, roomId: String, reportId: String, groupKey: String, name: String, specs: String, unit: String,
  department: String, location: String, raw: Number, recordedAt: Date, countedAt: Date, delta: Number,
}, { _id: false });

export const campaignReconciliationFields = {
  reconciliationRevision: { type: Number, default: undefined },
  lateMovementNotices: { default: undefined, type: [new mongoose.Schema({
    equipmentCode: String, reference: String, fromDepartment: String, toDepartment: String, effectiveOn: String, receivedAt: Date, actor: String,
  }, { _id: false })] },
  movementNotices: { default: undefined, type: [new mongoose.Schema({ description: String, recordedBy: String, recordedAt: Date })] },
  movementReviews: { default: undefined, type: [new mongoose.Schema({
    key: String, fingerprint: String, outcome: { type: String, enum: ['adjusted', 'unaffected'] }, evidence: String, actor: String, at: Date,
  }, { _id: false })] },
  closedMovementCases: { type: [new mongoose.Schema({ key: String, fingerprint: String, description: String }, { _id: false })], default: undefined },
  reconciliations: { default: undefined, type: [new mongoose.Schema({
    reference: String, line: String, quantity: Number, movedAt: Date, arrivedAt: Date, inTransitAtCutoff: Number, evidence: String, caseKey: String,
    source: countedGroup, destination: countedGroup, recordedAt: Date, recordedBy: String,
    voidedAt: Date, voidedBy: String, voidReason: String,
  })] },
};
