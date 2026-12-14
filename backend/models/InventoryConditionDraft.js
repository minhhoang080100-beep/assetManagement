import mongoose from 'mongoose';

// One annual source snapshot per asset. Exception rows describe evidence that
// could not be linked to an asset and are never eligible for a manual override.
const sourceText = { type: String, immutable: true };
const sourcePercent = { type: Number, min: 0, max: 100, immutable: true };
const schema = new mongoose.Schema({
  period: { type: Number, required: true, immutable: true },
  kind: { type: String, enum: ['equipment', 'exception'], required: true, immutable: true },
  site: { type: String, enum: ['CL', 'BT'], required: true, immutable: true },
  equipmentId: { type: mongoose.Schema.Types.ObjectId, immutable: true },
  code: sourceText, name: sourceText, department: sourceText,
  previousPercent: sourcePercent, suggestedPercent: sourcePercent, sourcePercent,
  basis: { type: String, enum: ['purchased', 'individual', 'group', 'unresolved'], immutable: true },
  sourceRef: sourceText, source2026Ref: sourceText, note: sourceText,
  needsReview: { type: Boolean, immutable: true },
  holdSuggestion: { type: Boolean, immutable: true, default: false },
  manualPercent: { type: Number, min: 0, max: 100, default: null },
  omitPercent: { type: Boolean, default: false },
  reviewNote: { type: String, maxlength: 1000, default: '' },
  revision: { type: Number, min: 0, default: 0 },
  reviewedAt: Date, reviewedBy: String,
}, { collection: 'inventoryconditiondrafts', versionKey: false });

export default mongoose.model('InventoryConditionDraft', schema);
