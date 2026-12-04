import mongoose from 'mongoose';

const userSchema = new mongoose.Schema({
  username: { type: String, required: true, unique: true, trim: true, lowercase: true },
  password: { type: String, required: true },
  // Every password reset invalidates all previously issued JWTs. Legacy rows
  // without this field are treated as version 0 until the first rotation.
  passwordVersion: { type: Number, default: 0, min: 0 },
  mustChangePassword: { type: Boolean, default: true, index: true },
  passwordChangedAt: { type: Date },
  fullName: { type: String, required: true, trim: true },
  isNamedAccount: { type: Boolean, default: false },
  inventoryIdentityVersion: { type: Number, default: 0, min: 0 },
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
  approvalAuthorityRevision: { type: Number, default: 0, min: 0, select: false },
}, { timestamps: true });

export default mongoose.model('User', userSchema);
