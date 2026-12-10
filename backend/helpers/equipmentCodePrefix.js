import { DEPARTMENTS, DEPT_CODE_MAP, UNIT_CODE_MAP, cleanDepartmentName } from './departments.js';
import EquipmentDepartment from '../models/EquipmentDepartment.js';

function normalizeLabel(value) {
  return String(value ?? '').normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('vi');
}

const registeredPrefixes = new Map();
const usedPrefixes = new Set();
for (const { group, items } of DEPARTMENTS) {
  for (const department of items) {
    const unitCode = UNIT_CODE_MAP[group];
    const departmentCode = DEPT_CODE_MAP[department];
    if (![unitCode, departmentCode].every(part => typeof part === 'string' && /^[A-Z0-9]+$/.test(part))) {
      throw new Error(`Thiếu mã viết tắt hợp lệ cho ${group} - ${department}.`);
    }
    const prefix = `CNT-TB-${unitCode}-${departmentCode}`;
    if (usedPrefixes.has(prefix)) throw new Error(`Mã phòng ban bị trùng: ${prefix}.`);
    usedPrefixes.add(prefix);
    const label = `${group} - ${department}`;
    registeredPrefixes.set(normalizeLabel(label), { department: label, prefix });
  }
}

function registeredDepartment(department) {
  const label = String(department ?? '').normalize('NFC').trim().replace(/\s+/gu, ' ');
  const separator = label.indexOf(' - ');
  if (separator < 1) return undefined;
  const unit = label.slice(0, separator);
  const room = cleanDepartmentName(label.slice(separator + 3));
  return registeredPrefixes.get(normalizeLabel(`${unit} - ${room}`));
}

export function getRegisteredEquipmentCodePrefix(department) {
  return registeredDepartment(department)?.prefix;
}

export async function resolveIssuingDepartment(department, session) {
  const row = registeredDepartment(department) || await EquipmentDepartment.findById(normalizeLabel(department))
    .select('department prefix -_id').session(session ?? null).lean();
  if (row) return row;
  throw Object.assign(new Error(
    'Phòng ban chưa có mã cấp thiết bị. HCTH có thể khai báo trong mục Thiết bị → Mã phòng ban.',
  ), { statusCode: 400 });
}

export async function listDepartmentCodeOptions(knownDepartments) {
  const custom = await EquipmentDepartment.find().select('department prefix -_id').lean();
  const rows = new Map([...registeredPrefixes.values(), ...custom].map(row => [normalizeLabel(row.department), row]));
  for (const department of knownDepartments) {
    const key = normalizeLabel(department);
    if (key && !rows.has(key) && !registeredDepartment(department)) rows.set(key, { department });
  }
  return [...rows.values()].sort((a, b) => a.department.localeCompare(b.department, 'vi'));
}

export async function registerDepartmentCode(department, unit, abbreviation, session) {
  const prefix = `CNT-TB-${UNIT_CODE_MAP[unit]}-${abbreviation}`;
  const existingUnit = Object.keys(UNIT_CODE_MAP).find(group => normalizeLabel(department).startsWith(normalizeLabel(group) + ' - '));
  if (existingUnit && existingUnit !== unit) {
    throw Object.assign(new Error('Đơn vị cấp mã phải khớp với đơn vị của phòng ban.'), { statusCode: 400 });
  }
  if (usedPrefixes.has(prefix) || registeredDepartment(department)) {
    throw Object.assign(new Error('Tên phòng ban hoặc mã viết tắt đã có trong danh mục.'), { statusCode: 409 });
  }
  const [created] = await EquipmentDepartment.create([{ _id: normalizeLabel(department), department, prefix }], { session });
  return { department: created.department, prefix: created.prefix };
}
