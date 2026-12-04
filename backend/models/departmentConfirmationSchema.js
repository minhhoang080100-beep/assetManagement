import mongoose from 'mongoose';

export const departmentConfirmationSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, required: true },
  username: { type: String, required: true },
  fullName: String,
  department: { type: String, required: true },
  confirmedAt: { type: Date, required: true },
  comment: { type: String, required: true },
  revision: { type: Number, required: true },
}, { _id: false });
