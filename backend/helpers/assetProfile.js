import { z } from 'zod';
import { matchesEquipmentTag } from './equipmentIdentity.js';
import { VALID_EQUIPMENT_TYPES } from './constants.js';

export const commonFields = {
  manufacturer: 'Hãng sản xuất', model: 'Model', serial: 'Serial / số máy',
  specs: 'Mô tả kỹ thuật trong danh mục',
  localName: 'Tên gọi tại phòng', accountingCode: 'Mã trên sổ kế toán', purchaseYear: 'Năm mua',
  purchaseRef: 'Chứng từ mua', price: 'Đơn giá (đồng)', supplier: 'Nhà cung cấp',
  handoverOn: 'Ngày tiếp nhận', inServiceOn: 'Ngày đưa vào sử dụng', warrantyUntil: 'Bảo hành đến ngày',
  accessories: 'Phụ kiện bàn giao', conditionNote: 'Mô tả hiện trạng, hư hỏng',
  operatingCondition: 'Khả năng sử dụng', qualityGrade: 'Đánh giá phẩm chất',
  departmentRecommendation: 'Đề nghị của phòng ban', recommendationNote: 'Nội dung, lý do đề nghị',
  observedLocation: 'Vị trí quan sát tại phòng',
  parentCode: 'Mã thiết bị chính của bộ (nếu có)',
  tagLocation: 'Vị trí thực thấy khi đối chiếu tem',
  locationId: 'Mã địa điểm thực thấy',
};
export const fieldsByType = {
  MT: { cpu: 'Bộ xử lý', ram: 'RAM', storage: 'Ổ lưu trữ và dung lượng', os: 'Hệ điều hành', hostname: 'Tên máy', display: 'Màn hình' },
  NT: { material: 'Chất liệu', dimensions: 'Kích thước', color: 'Màu sắc', design: 'Kiểu dáng, số chỗ/ngăn' },
  MI: { printTech: 'Công nghệ in', paperSize: 'Khổ giấy', toner: 'Loại mực', connectivity: 'Kết nối', pageCount: 'Bộ đếm trang' },
  DH: { capacity: 'Công suất lạnh', indoorUnit: 'Model/serial dàn lạnh', outdoorUnit: 'Model/serial dàn nóng', outdoorLocation: 'Vị trí dàn nóng' },
  MP: { printTech: 'Công nghệ in', paperSize: 'Khổ giấy', toner: 'Loại mực', pageCount: 'Bộ đếm trang' },
  MF: { paperSize: 'Khổ giấy', connectivity: 'Kết nối' }, MS: { paperSize: 'Khổ quét', resolution: 'Độ phân giải' },
  MC: { resolution: 'Độ phân giải', brightness: 'Độ sáng', connectivity: 'Cổng kết nối' },
  'ĐT': { connectivity: 'Kiểu kết nối', extension: 'Số máy nhánh' },
  CM: { resolution: 'Độ phân giải', recorder: 'Đầu ghi', installation: 'Vị trí lắp đặt' },
  'MĐ': { range: 'Dải đo', accuracy: 'Độ chính xác' }, OT: { plate: 'Biển kiểm soát', chassis: 'Số khung' },
  PCCC: { medium: 'Chất chữa cháy', mass: 'Khối lượng danh định', lastService: 'Ngày kiểm tra hoặc nạp lại' },
  LAN: { ports: 'Số cổng', speed: 'Tốc độ', installation: 'Vị trí tủ lắp' },
  UPS: { capacity: 'Công suất', battery: 'Loại ắc quy', lastService: 'Ngày thay ắc quy' },
  TV: { display: 'Kích thước màn hình', resolution: 'Độ phân giải', connectivity: 'Cổng kết nối' },
  TB: { detail: 'Thông số riêng' },
};
export const tagStates = ['UNTAGGED', 'PRINTED', 'VERIFIED', 'REPRINT'];
export const fieldLabels = Object.assign({}, commonFields, ...Object.values(fieldsByType));
export const fieldOptions = {
  operatingCondition: ['Hoạt động bình thường', 'Hoạt động hạn chế', 'Không sử dụng được', 'Chưa kiểm tra được'],
  qualityGrade: ['Còn tốt', 'Kém phẩm chất', 'Mất phẩm chất', 'Chưa đánh giá'],
  departmentRecommendation: ['Tiếp tục sử dụng', 'Bảo dưỡng', 'Sửa chữa', 'Thay thế', 'Điều chuyển',
    'Đề nghị thanh lý', 'Đề nghị tiêu hủy', 'Khác'],
};
export const rootFields = ['purchaseYear', 'price', 'supplier', 'warrantyUntil', 'accessories', 'specs'];
const dateFields = ['handoverOn', 'inServiceOn', 'warrantyUntil', 'lastService'];
const numericFields = ['purchaseYear', 'price', 'pageCount', 'ports'];
const profileError = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const imagePath = z.string().regex(/^\/uploads\/[A-Za-z0-9][A-Za-z0-9._-]{0,247}\.(?:jpe?g|png|gif|webp)$/i);

export function validateFieldOption(key, value) {
  if (value && Object.hasOwn(fieldOptions, key) && !fieldOptions[key].includes(value)) {
    throw profileError(`Giá trị không hợp lệ ở trường ${fieldLabels[key]}.`);
  }
}

export const profileUpdateSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  typeCode: z.enum(VALID_EQUIPMENT_TYPES),
  values: z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9]*$/), z.string().trim().max(600)).default({}),
  source: z.string().trim().min(1).max(300),
  assessment: z.enum(['REPORTED', 'VERIFIED']),
  observedOn: z.iso.date(),
  tagStatus: z.enum(tagStates).optional(),
  scannedCode: z.string().trim().max(500).optional(),
  locationId: z.string().trim().max(64).optional(),
  photos: z.array(imagePath).max(12).default([]),
}).strict().refine(body => !body.locationId || body.tagStatus === 'VERIFIED', 'Cần đối chiếu tem để xác nhận địa điểm.');

export function inferEquipmentType(equipment) {
  const codeType = (equipment.legacyCode || equipment.code).match(/-([^.-]+)\.\d{2,4}-/)?.[1];
  return equipment.assetProfile?.typeCode || (VALID_EQUIPMENT_TYPES.includes(codeType) ? codeType : 'TB');
}

function scannedAsset(value) {
  if (!value) return '';
  if (!/^https?:\/\//i.test(value)) return value;
  try {
    const match = new URL(value).pathname.match(/^\/equipment\/([^/]+)\/?$/);
    return match ? decodeURIComponent(match[1]) : '';
  } catch { return ''; }
}

function fieldValue(equipment, key) {
  const value = rootFields.includes(key) ? equipment[key] : equipment.assetProfile?.values?.[key];
  if (key === 'warrantyUntil' && value) return new Date(value).toISOString().slice(0, 10);
  return value == null ? '' : String(value);
}

// A later unverified report must not replace the last confirmed result in statistics.
export function verifiedCondition(changes) {
  const latest = {};
  const observations = (changes ?? []).filter(entry => entry?.assessment === 'VERIFIED' && entry.observedOn
    && entry.fields?.some(field => field.key === 'qualityGrade' || field.key === 'operatingCondition'));
  observations.sort((a, b) => a.observedOn.localeCompare(b.observedOn)
    || new Date(a.recordedAt ?? 0).getTime() - new Date(b.recordedAt ?? 0).getTime());
  for (const observation of observations) {
    for (const { key, after } of observation.fields) {
      if (key === 'qualityGrade') latest.qualityGrade = after || 'Chưa đánh giá';
      if (key === 'operatingCondition') latest.operatingCondition = after || 'Chưa kiểm tra được';
    }
  }
  return latest;
}

export function buildAssetProfileUpdate(asset, body, username, now = new Date(), { confirmExistingPhotos = false } = {}) {
  const profile = asset.assetProfile || {};
  if ((profile.revision || 0) !== body.expectedRevision) {
    throw profileError('Hồ sơ đã thay đổi. Hãy tải lại trước khi cập nhật.', 409);
  }
  if (body.observedOn > new Date(now.getTime() + 7 * 3600000).toISOString().slice(0, 10)) {
    throw profileError('Ngày đối chiếu không thể ở tương lai.');
  }
  const existingPhotos = profile.photos || [];
  const newPhotos = [...new Set(body.photos.filter(path => !existingPhotos.includes(path)))];
  if (existingPhotos.length + newPhotos.length > 12) throw profileError('Mỗi thiết bị lưu tối đa 12 ảnh nhận diện.');
  const typeFields = fieldsByType[body.typeCode];
  const change = { username, recordedAt: now, observedOn: body.observedOn, source: body.source, assessment: body.assessment,
    equipmentDepartment: asset.department, fields: [] };
  const set = { 'assetProfile.typeCode': body.typeCode };
  const events = [...(profile.changes || [])].sort((a, b) => String(a.observedOn).localeCompare(String(b.observedOn)));
  const laterFact = key => events.some(entry => entry.observedOn > body.observedOn && entry.fields.some(field => field.key === key));
  function historicalValue(key, fallback) {
    if (!laterFact(key)) return fallback;
    const entry = events.findLast(event => event.observedOn <= body.observedOn && event.fields.some(field => field.key === key));
    return entry?.fields.find(field => field.key === key)?.after || '';
  }
  function record(key, before, after) { change.fields.push({ key, before: String(before ?? ''), after: String(after ?? '') }); }
  if (body.typeCode !== (profile.typeCode || inferEquipmentType(asset))) {
    if (laterFact('typeCode') || Object.keys(profile.values || {}).some(key => !Object.hasOwn(commonFields, key) && laterFact(key))) {
      throw profileError('Đã có ghi nhận cấu hình sau ngày này. Hãy dùng ngày đối chiếu mới khi đổi loại.', 409);
    }
    record('typeCode', profile.typeCode || inferEquipmentType(asset), body.typeCode);
    for (const key of Object.keys(profile.values || {})) {
      if (profile.values[key] && !Object.hasOwn(commonFields, key) && !Object.hasOwn(typeFields, key)) {
        set[`assetProfile.values.${key}`] = null;
        record(key, profile.values[key], '');
      }
    }
  }
  for (const [key, value] of Object.entries(body.values)) {
    if (!Object.hasOwn(commonFields, key) && !Object.hasOwn(typeFields, key)) throw profileError('Thông số không thuộc loại thiết bị đã chọn.');
    validateFieldOption(key, value);
    if (['tagLocation', 'locationId'].includes(key) && body.tagStatus !== 'VERIFIED') throw profileError('Cần đối chiếu mã tem trước khi ghi vị trí xác minh.');
    if (value && dateFields.includes(key) && !z.iso.date().safeParse(value).success) throw profileError(`Ngày không hợp lệ ở trường ${fieldLabels[key]}.`);
    if (value && numericFields.includes(key)) {
      const valid = key === 'price'
        ? /^\d+(\.\d+)?$/.test(value) && Number(value) <= Number.MAX_SAFE_INTEGER
        : /^\d+$/.test(value) && Number.isSafeInteger(Number(value));
      if (!valid) throw profileError(`Giá trị không hợp lệ ở trường ${fieldLabels[key]}.`);
    }
    if (key === 'purchaseYear' && value && (+value < 1990 || +value > 2100)) throw profileError('Năm mua phải từ 1990 đến 2100.');
    if (key === 'parentCode' && laterFact(key)) {
      throw profileError('Đã có liên kết bộ được ghi nhận sau ngày này. Vui lòng đối chiếu lại lịch sử lắp đặt.', 409);
    }
    const before = historicalValue(key, fieldValue(asset, key));
    if (!before && !value) continue;
    const normalized = numericFields.includes(key) && value ? String(Number(value)) : value;
    if (!laterFact(key)) {
      set[rootFields.includes(key) ? key : `assetProfile.values.${key}`] =
        normalized && rootFields.includes(key) && numericFields.includes(key) ? Number(normalized) : normalized || null;
    }
    record(key, before, normalized);
  }
  if (body.tagStatus) {
    if (body.tagStatus === 'VERIFIED' && (!matchesEquipmentTag(asset, scannedAsset(body.scannedCode)) || !body.values.tagLocation || body.assessment !== 'VERIFIED')) {
      throw profileError('Để xác nhận tem, đối chiếu đúng mã, ghi vị trí thực thấy và chọn Đã xác minh.');
    }
    if (!laterFact('tagStatus')) set['assetProfile.tagStatus'] = body.tagStatus;
    record('tagStatus', historicalValue('tagStatus', profile.tagStatus), body.tagStatus);
  }
  for (const path of newPhotos) record('photo', '', path);
  if (confirmExistingPhotos) {
    for (const path of body.photos.filter(photo => existingPhotos.includes(photo))) record('photo', path, path);
  }
  if (!change.fields.length) throw profileError('Chưa có thông tin cần cập nhật hoặc xác minh.');
  const push = { 'assetProfile.changes': change };
  if (newPhotos.length) push['assetProfile.photos'] = { $each: newPhotos };
  return { $set: set, $inc: { 'assetProfile.revision': 1 }, $push: push };
}
