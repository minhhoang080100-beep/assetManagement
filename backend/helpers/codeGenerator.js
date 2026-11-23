import Counter from '../models/Counter.js';

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function getCurrentMaxSequence(model, field, prefix, session) {
  const regex = new RegExp(`^${escapeRegExp(prefix)}-(\\d+)$`);
  let query = model.find({ [field]: { $regex: regex } }).select(field).lean();
  if (session) query = query.session(session);
  const docs = await query;

  return docs.reduce((max, doc) => {
    const match = String(doc[field] || '').match(regex);
    const value = match ? Number(match[1]) : 0;
    return Number.isFinite(value) && value > max ? value : max;
  }, 0);
}

export async function generateSequentialCode({
  key,
  prefix,
  model,
  field = 'code',
  width = 3,
  session,
}) {
  const counterKey = `${key}:${prefix}`;
  let counterQuery = Counter.findOne({ key: counterKey });
  if (session) counterQuery = counterQuery.session(session);
  let counter = await counterQuery;

  if (!counter) {
    const currentMax = await getCurrentMaxSequence(model, field, prefix, session);
    try {
      if (session) {
        [counter] = await Counter.create([{ key: counterKey, seq: currentMax }], { session });
      } else {
        counter = await Counter.create({ key: counterKey, seq: currentMax });
      }
    } catch (error) {
      // A duplicate-key/write-conflict aborts a MongoDB transaction even when
      // JavaScript catches it. Propagate so withTransaction can retry the whole
      // callback on a fresh snapshot. The legacy non-transaction path may
      // safely re-read the counter created by the competing request.
      if (session || error.code !== 11000) throw error;
      counter = await Counter.findOne({ key: counterKey });
    }
  }

  for (let attempt = 0; attempt < 10; attempt++) {
    const next = await Counter.findOneAndUpdate(
      { key: counterKey },
      { $inc: { seq: 1 } },
      { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true, session }
    );

    const code = `${prefix}-${String(next.seq).padStart(width, '0')}`;
    let existsQuery = model.exists({ [field]: code });
    if (session) existsQuery = existsQuery.session(session);
    const exists = await existsQuery;
    if (!exists) return code;
  }

  throw new Error(`Không thể sinh mã mới cho tiền tố ${prefix}`);
}
