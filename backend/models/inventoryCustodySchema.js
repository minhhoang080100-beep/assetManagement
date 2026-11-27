import mongoose from 'mongoose';

export const inventoryCustodySchema = new mongoose.Schema({
  signedReference: { type: String, required: true },
  hcthLocation: { type: String, required: true },
  accountingDepartment: { type: String, required: true },
  sentBy: { type: String, required: true },
  senderId: { type: mongoose.Schema.Types.ObjectId, required: true },
  sentAt: { type: Date, required: true },
  receivedBy: String,
  receiverId: mongoose.Schema.Types.ObjectId,
  receivedAt: Date,
  accountingLocation: String,
}, { _id: false });
