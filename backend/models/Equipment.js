import mongoose from 'mongoose';

const eventSchema = new mongoose.Schema({
  date: { type: Date, default: Date.now },
  type: { type: String, enum: ['Bảo dưỡng', 'Sửa chữa', 'Thay thế linh kiện', 'Nghiệm thu mới', 'Nhập kho', 'Kiểm kê', 'Thanh lý'] },
  description: { type: String, trim: true },
  // Makes cross-collection workflow updates retry-safe without duplicating
  // history entries when a standalone development database cannot transact.
  sourceId: { type: String, trim: true }
});

const workflowReservationSchema = new mongoose.Schema({
  type: { type: String, enum: ['REPAIR', 'MAINTENANCE', 'DISPOSAL'], required: true },
  workflowId: { type: mongoose.Schema.Types.ObjectId, required: true },
  itemId: { type: mongoose.Schema.Types.ObjectId },
  reservedAt: { type: Date, required: true, default: Date.now },
}, { _id: false });

const equipmentSchema = new mongoose.Schema({
  code: { type: String, required: true, unique: true, trim: true, index: true },
  name: { type: String, required: true, trim: true },
  specs: { type: String, trim: true },
  department: { type: String, trim: true, index: true },
  status: { type: String, enum: ['Tốt', 'Đang sửa chữa', 'Kém phẩm chất', 'Thanh lý'], default: 'Tốt' },
  condition: { type: Number, default: 100, min: 0, max: 100 },
  purchaseYear: { type: Number, min: 1990, max: 2100 },
  price: { type: Number, min: 0, default: 0 },
  supplier: { type: String, trim: true },
  supplierPhone: { type: String, trim: true },
  accessories: { type: String, trim: true },
  warrantyMonths: { type: Number, min: 0 },
  warrantyUntil: { type: Date },
  custodianName: { type: String, trim: true },
  procurementSource: {
    requestId: { type: mongoose.Schema.Types.ObjectId, ref: 'ProcurementRequest' },
    itemId: { type: mongoose.Schema.Types.ObjectId },
    unitIndex: { type: Number, min: 0 },
  },
  images: [{ type: String, trim: true }],
  history: [eventSchema],
  workflowReservation: workflowReservationSchema,
  archivedAt: { type: Date, index: true },
  archivedBy: { type: String, trim: true },
  archiveReason: { type: String, trim: true }
}, { timestamps: true });

equipmentSchema.index(
  {
    'procurementSource.requestId': 1,
    'procurementSource.itemId': 1,
    'procurementSource.unitIndex': 1,
  },
  {
    unique: true,
    partialFilterExpression: { 'procurementSource.requestId': { $exists: true } },
    name: 'unique_procurement_import_unit',
  },
);

export default mongoose.model('Equipment', equipmentSchema);
