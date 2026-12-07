import mongoose from 'mongoose';
import { inventoryCustodySchema } from './inventoryCustodySchema.js';

const inventoryItemSchema = new mongoose.Schema({
  equipmentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Equipment' },
  equipmentCode: { type: String, required: true, trim: true },
  equipmentName: { type: String, required: true, trim: true },
  department: { type: String, required: true, trim: true },
  specs: String,
  bookStatus: String,
  bookCondition: { type: Number, min: 0, max: 100 },
  bookUpdatedAt: Date,
  presence: { type: String, enum: ['unchecked', 'found', 'missing'] },
  actualStatus: { type: String, enum: ['Tốt', 'Đang sửa chữa', 'Kém phẩm chất', 'Thanh lý'] },
  condition: { type: Number, min: 0, max: 100 },
  note: { type: String, trim: true },
  recommendation: { type: String, enum: ['Không', 'Sửa chữa', 'Thanh lý'] },
  inspectorName: { type: String, trim: true, maxlength: 200 },
  checkedBy: String,
  checkedById: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  checkedByName: String,
  checkedAt: Date,
  reconciliationNote: String,
}, { _id: false });

const extraSchema = new mongoose.Schema({
  equipmentName: { type: String, required: true, trim: true },
  equipmentCode: { type: String, trim: true },
  note: { type: String, required: true, trim: true },
  inspectorName: { type: String, trim: true, maxlength: 200 },
  checkedBy: { type: String, required: true },
  checkedById: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  checkedByName: String,
  checkedAt: { type: Date, required: true },
});

const quantityLineSchema = new mongoose.Schema({
  reference: { type: String, required: true, trim: true, maxlength: 200 },
  name: { type: String, required: true, trim: true, maxlength: 500 },
  unit: { type: String, trim: true, maxlength: 100 },
  bookQuantity: { type: Number, default: null, min: 0, validate: n => n == null || Number.isSafeInteger(n) },
  mode: { type: String, required: true, enum: ['coded', 'bulk'] },
  equipmentCodes: [String],
  extraIds: [mongoose.Schema.Types.ObjectId],
  countedQuantity: { type: Number, min: 0, validate: Number.isSafeInteger },
  confirmed: { type: Boolean, default: false },
  inspectorName: { type: String, trim: true, maxlength: 200 },
  checkedBy: String,
  checkedById: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  checkedByName: String,
  checkedAt: Date,
  note: { type: String, maxlength: 3000 },
});

const inventoryAuditSchema = new mongoose.Schema({
  title: { type: String, required: true, trim: true },
  period: { type: String, required: true, trim: true },
  department: { type: String, trim: true },
  createdBy: { type: String, trim: true },
  counters: { type: [new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    identityVersion: { type: Number, min: 0, required: true },
    username: { type: String, required: true },
    fullName: { type: String, required: true },
    department: { type: String, required: true },
  }, { _id: false })], default: undefined },
  items: [inventoryItemSchema],
  inventoryVersion: Number,
  creationKey: String,
  creationScope: { type: String, enum: ['department', 'selection'] },
  recountOf: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryAudit' },
  extras: { type: [extraSchema], default: undefined },
  quantityLines: { type: [quantityLineSchema], default: undefined },
  productCounts: { type: [new mongoose.Schema({
    key: { type: String, required: true },
    equipmentCodes: { type: [String], required: true },
    actualQuantity: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
    inspectorName: { type: String, required: true, trim: true, maxlength: 200 },
    checkedBy: { type: String, required: true },
    checkedById: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    checkedByName: String,
    checkedAt: { type: Date, required: true },
    note: { type: String, maxlength: 3000 },
  }, { _id: false })], default: undefined },
  status: { type: String, enum: ['Đang kiểm kê', 'Hoàn tất'], default: 'Đang kiểm kê' },
  completedDate: { type: Date },
  completedBy: String,
  retentionUntil: Date,
  custody: inventoryCustodySchema,
  revision: { type: Number, min: 0, default: 0 },
  completionToken: { type: String, select: false },
}, { timestamps: true });

export default mongoose.model('InventoryAudit', inventoryAuditSchema);
