import Counter from '../models/Counter.js';
import Equipment from '../models/Equipment.js';
import { resolveIssuingDepartment } from './equipmentCodePrefix.js';

export async function allocateDepartmentEquipmentBatch(department, count, session) {
  if (!Number.isSafeInteger(count) || count < 1) throw new RangeError('Số mã cần cấp phải là số nguyên dương.');
  if (!session?.inTransaction()) throw new Error('Cần cấp mã và lưu thiết bị trong cùng giao dịch.');
  const issuer = await resolveIssuingDepartment(department, session);
  const { prefix } = issuer;
  const key = `equipment-department:${prefix}`;

  // The indexed prefix includes archived and transferred equipment. Padding on
  // a previous label can differ, so compare its numeric suffix, not its text.
  const [existing] = await Equipment.aggregate([
    { $match: { code: { $regex: `^${prefix}-[0-9]+$` } } },
    { $project: { _id: 0, number: { $convert: {
      input: { $substrBytes: ['$code', prefix.length + 1, -1] },
      to: 'double', onError: Number.MAX_SAFE_INTEGER, onNull: 0,
    } } } },
    { $group: { _id: null, highest: { $max: '$number' } } },
  ]).session(session);

  const highWater = { $max: [{ $ifNull: ['$seq', 0] }, existing?.highest ?? 0] };
  let last;
  try {
    const counter = await Counter.findOneAndUpdate({ key }, [
      { $set: { seq: { $add: [highWater, count] } } },
    ], { session, upsert: true, returnDocument: 'after', updatePipeline: true }).lean();
    last = counter.seq;
  } catch (error) {
    // Two first allocations can race on the unique counter key. That aborts
    // the transaction, so retry the whole operation on a fresh snapshot.
    if (error.code === 11000 && error.keyPattern?.key === 1) error.addErrorLabel('TransientTransactionError');
    throw error;
  }
  if (!Number.isSafeInteger(last) || last < count) {
    throw Object.assign(new Error(`Dãy số của ${prefix} vượt giới hạn cấp mã.`), { statusCode: 409 });
  }
  const first = last - count + 1;
  const codes = Array.from({ length: count }, (_, index) => `${prefix}-${String(first + index).padStart(3, '0')}`);
  return { department: issuer.department, codes };
}
