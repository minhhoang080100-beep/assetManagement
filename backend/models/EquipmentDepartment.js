import mongoose from 'mongoose';

const schema = new mongoose.Schema({
  _id: { type: String, required: true },
  department: { type: String, required: true, immutable: true },
  prefix: { type: String, required: true, unique: true, immutable: true },
}, { timestamps: true });

export default mongoose.model('EquipmentDepartment', schema, 'equipmentdepartments');
