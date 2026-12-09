import { createHash } from 'node:crypto';
import Equipment from '../models/Equipment.js';
import { allocateDepartmentEquipmentBatch } from './equipmentCodes.js';
import { resolveIssuingDepartment } from './equipmentCodePrefix.js';
import { inferEquipmentType } from './assetProfile.js';

import { importedEquipmentId, normalizeEquipmentCode } from './equipmentIdentity.js';
export { normalizeEquipmentCode } from './equipmentIdentity.js';

export function findDuplicateEquipmentCodes(items) {
  const groups = new Map();
  for (const item of items) {
    const key = normalizeEquipmentCode(item?.code);
    if (!key) continue;
    const group = groups.get(key) || [];
    group.push(String(item.code).trim());
    groups.set(key, group);
  }
  return [...groups.values()].filter((group) => group.length > 1);
}

export function summarizeCodeConflicts(groups, limit = 10) {
  return groups
    .slice(0, limit)
    .map((group) => [...new Set(group)].join(' / '));
}


// Each source code identifies one physical asset across workbooks and departments.
// Rows without a source code are identifiable only within a particular import.
// Using the existing unique _id index also covers concurrent imports.
export function equipmentImportRowIds(items, importId) {
  let anonymousRow = 0;
  return items.map(({ code }) => {
    const source = normalizeEquipmentCode(code);
    if (!source && !importId) {
      throw Object.assign(new Error('Cần mã lần nhập (importId) khi tệp có dòng chưa có mã nguồn.'), { statusCode: 400 });
    }
    if (source) return importedEquipmentId(source);
    const key = ['catalog-import', importId, ++anonymousRow];
    return createHash('sha256').update(JSON.stringify(key)).digest('hex').slice(0, 24);
  });
}

export async function prepareEquipmentImport(items, importId, session) {
  const ids = equipmentImportRowIds(items, importId);
  const sources = items.map(item => item.code?.normalize('NFKC')).filter(Boolean);
  const existing = await Equipment.find({ $or: [
    { _id: { $in: ids } }, { code: { $in: sources } }, { importedCode: { $in: sources } }, { legacyCode: { $in: sources } },
  ] }).collation({ locale: 'vi', strength: 2 }).select('code importedCode').limit(10).session(session).lean();
  if (existing.length) {
    const codes = existing.map(item => item.importedCode ? `${item.code} (mã nguồn ${item.importedCode})` : item.code);
    throw Object.assign(new Error(`Đợt nhập có thiết bị đã đăng ký: ${codes.join(', ')}. Chưa ghi thêm dòng nào.`), { statusCode: 409 });
  }
  if (sources.some(code => /^CNT-TB-/i.test(code))) {
    throw Object.assign(new Error('Phần mềm tự cấp mã CNT-TB theo đơn vị và phòng ban. Với thiết bị mới, hãy để trống ô mã hoặc điền mã nguồn trên sổ cũ.'), { statusCode: 400 });
  }

  const byDepartment = new Map();
  const labels = new Map();
  for (const [index, item] of items.entries()) {
    if (!labels.has(item.department)) {
      const owner = await resolveIssuingDepartment(item.department, session);
      labels.set(item.department, owner.department);
    }
    const department = labels.get(item.department);
    if (!byDepartment.has(department)) byDepartment.set(department, []);
    byDepartment.get(department).push(index);
  }
  const records = new Array(items.length);
  for (const department of [...byDepartment.keys()].sort()) {
    const indices = byDepartment.get(department);
    const allocated = await allocateDepartmentEquipmentBatch(department, indices.length, session);
    indices.forEach((index, offset) => {
      const { code: source, ...item } = items[index];
      records[index] = {
        ...item, _id: ids[index], department: allocated.department, code: allocated.codes[offset], importedCode: source || undefined,
        assetProfile: { typeCode: inferEquipmentType({ code: source || '' }) },
      };
    });
  }
  return records;
}
