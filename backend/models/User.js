import mongoose from 'mongoose';

const userSchema = new mongoose.Schema({
  username: { type: String, required: true, unique: true, trim: true, lowercase: true },
  password: { type: String, required: true },
  fullName: { type: String, required: true, trim: true },
  role: { type: String, enum: ['ADMIN', 'HCTH', 'MANAGER', 'USER', 'DIRECTOR', 'DEPUTY_DIRECTOR'], default: 'USER' },
  department: { type: String, required: true, trim: true, index: true },
  isActive: { type: Boolean, default: true, index: true },
  approvalDelegation: {
    isActive: { type: Boolean, default: false },
    reference: { type: String, trim: true },
    validFrom: { type: Date },
    validUntil: { type: Date },
    scopes: [{ type: String, enum: ['PROCUREMENT', 'REPAIR', 'MAINTENANCE', 'DISPOSAL'] }],
  },
}, { timestamps: true });

export default mongoose.model('User', userSchema);
