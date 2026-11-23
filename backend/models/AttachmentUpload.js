import mongoose from 'mongoose';

// The generated filename is also the MongoDB _id. MongoDB always enforces the
// _id index, so this registry remains safe when production autoIndex is off.
const attachmentUploadSchema = new mongoose.Schema({
  _id: { type: String, required: true, trim: true },
  path: { type: String, required: true, trim: true },
  uploadedBy: { type: String, required: true, trim: true },
  uploadedById: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  uploadedRole: { type: String, required: true, trim: true },
  uploadedDepartment: { type: String, required: true, trim: true },
  uploadedAsHcth: { type: Boolean, required: true, default: false },
  storageMode: { type: String, enum: ['disk', 'gridfs'], required: true },
  storageId: { type: mongoose.Schema.Types.ObjectId },
  originalName: { type: String, required: true, trim: true },
  contentType: { type: String, required: true, trim: true },
  size: { type: Number, required: true, min: 0 },
}, { timestamps: true, versionKey: false });

export default mongoose.model('AttachmentUpload', attachmentUploadSchema);
