import mongoose from 'mongoose';

const version = new mongoose.Schema({
  effectiveOn: { type: String, required: true }, recordedAt: { type: Date, required: true },
  recordedBy: { type: String, required: true }, reference: { type: String, required: true },
  site: { type: String, required: true }, building: String, floor: String,
  room: { type: String, required: true }, active: { type: Boolean, required: true },
}, { _id: false });

const location = new mongoose.Schema({
  _id: { type: String, required: true }, revision: { type: Number, required: true },
  versions: { type: [version], required: true },
}, { versionKey: false });

export default mongoose.model('AssetLocation', location, 'assetlocations');
