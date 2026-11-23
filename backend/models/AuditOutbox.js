import mongoose from 'mongoose';

// _id is the audit event UUID, so MongoDB's built-in _id index is the
// idempotency key even when production auto-index creation is disabled.
const auditOutboxSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  eventId: { type: String, required: true },
  action: { type: String, required: true, trim: true },
  entity: { type: String, required: true, trim: true },
  entityId: { type: String, trim: true },
  user: { type: String, required: true, trim: true },
  details: { type: String, trim: true },
  createdAt: { type: Date, required: true },
}, {
  collection: 'auditoutboxes',
  versionKey: false,
  strict: true,
});

export default mongoose.model('AuditOutbox', auditOutboxSchema);
