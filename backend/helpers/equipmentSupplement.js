import { createHash } from 'node:crypto';
import { z } from 'zod';
import { isHcth } from './accessControl.js';
import { commonFields, fieldOptions, fieldsByType, inferEquipmentType, validateFieldOption } from './assetProfile.js';

const commonKeys = ['localName', 'manufacturer', 'model', 'serial', 'specs', 'accessories', 'observedLocation', 'conditionNote',
  'operatingCondition', 'qualityGrade', 'departmentRecommendation', 'recommendationNote'];
export const supplementFields = {
  commonFields: Object.fromEntries(commonKeys.map(key => [key, commonFields[key]])),
  fieldsByType, fieldOptions,
};
export const objectId = z.string().regex(/^[0-9a-f]{24}$/i);
export const requestId = z.uuid();
const revision = z.number().int().nonnegative();
const text = max => z.string().trim().min(1).max(max);
const key = z.string().regex(/^[A-Za-z][A-Za-z0-9]*$/);
const unique = schema => schema.refine(items => new Set(items).size === items.length, 'Danh sách có mục trùng.');
const image = z.string().regex(/^\/uploads\/[A-Za-z0-9][A-Za-z0-9._-]{0,247}\.(?:jpe?g|png|gif|webp)$/i);
const observation = {
  equipmentName: text(200).optional(), reporterName: text(150).optional(),
  observedOn: z.iso.date(), source: text(300),
  values: z.record(key, text(600)).default({}), photos: unique(z.array(image).max(12)).default([]),
};
export const createSupplementSchema = z.object({
  ...observation, requestId, equipmentId: objectId.optional(),
}).strict();
export const resubmitSchema = z.object({ ...observation, expectedRevision: revision }).strict();
export const reviewSchema = z.object({
  action: z.enum(['accept', 'clarify', 'dismiss']), expectedRevision: revision,
  expectedProfileRevision: revision.optional(), note: z.string().trim().max(1000).optional(),
  acceptedFields: unique(z.array(key).max(64)).default([]),
  acceptedPhotos: unique(z.array(image).max(12)).default([]), equipmentId: objectId.optional(),
  expectedDepartment: z.string().trim().max(300).optional(),
}).strict();

export const supplementError = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });

export function supplementScope(user) {
  if (isHcth(user)) return {};
  if (['USER', 'MANAGER'].includes(user?.role) && user.department) return { department: user.department };
  return null;
}

export function validatedObservation(body, asset, user, now = new Date()) {
  const submittedByName = user.isNamedAccount ? user.fullName?.trim() : body.reporterName;
  if (!submittedByName) throw supplementError('Cần ghi họ tên người trực tiếp cung cấp thông tin.');
  if (!asset && (!body.equipmentName || !body.values.observedLocation)) {
    throw supplementError('Thiết bị chưa xác định cần có tên mô tả và vị trí thực thấy.');
  }
  if (body.observedOn > new Date(now.getTime() + 7 * 3600000).toISOString().slice(0, 10)) {
    throw supplementError('Ngày quan sát không thể ở tương lai.');
  }
  const keys = Object.keys(body.values);
  if (!keys.length && !body.photos.length) throw supplementError('Cần ít nhất một thông tin hoặc một ảnh thực tế.');
  const typeFields = asset ? (fieldsByType[inferEquipmentType(asset)] || {}) : {};
  for (const field of keys) {
    if (!Object.hasOwn(supplementFields.commonFields, field) && !Object.hasOwn(typeFields, field)) {
      throw supplementError('Thông tin đề xuất không thuộc các trường được phép của loại thiết bị.');
    }
    validateFieldOption(field, body.values[field]);
    if (['ports', 'pageCount'].includes(field) && (!/^\d+$/.test(body.values[field]) || !Number.isSafeInteger(Number(body.values[field])))) {
      throw supplementError('Số cổng hoặc bộ đếm trang phải là số nguyên không âm.');
    }
    if (field === 'lastService' && !z.iso.date().safeParse(body.values[field]).success) throw supplementError('Ngày bảo dưỡng không hợp lệ.');
  }
  return { equipmentName: asset?.name || body.equipmentName, submittedByName, submittedById: user.id,
    submittedBy: user.username, submittedDepartment: user.department, observedOn: body.observedOn,
    source: body.source, values: body.values, photos: body.photos };
}

export function reviewDecision(body, proposal) {
  const { action, acceptedFields, acceptedPhotos, note } = body;
  if (action !== 'accept') {
    if (!note) throw supplementError('Cần ghi lý do để người gửi biết nội dung cần xử lý.');
    if (acceptedFields.length || acceptedPhotos.length || body.equipmentId || body.expectedDepartment !== undefined || body.expectedProfileRevision != null) {
      throw supplementError('Chỉ chọn dữ liệu để cập nhật khi duyệt đề xuất.');
    }
    return action === 'clarify' ? 'NEEDS_INFO' : 'DISMISSED';
  }
  if (body.expectedProfileRevision == null) throw supplementError('Cần tải hồ sơ hiện tại trước khi duyệt.');
  if (!acceptedFields.length && !acceptedPhotos.length) throw supplementError('Cần chọn ít nhất một thông tin hoặc ảnh để duyệt.');
  if (acceptedFields.some(field => !Object.hasOwn(proposal.values || {}, field))
      || acceptedPhotos.some(photo => !proposal.photos.includes(photo))) {
    throw supplementError('Chỉ được duyệt các thông tin và ảnh có trong lần gửi này.');
  }
  if (!note && (acceptedFields.length < Object.keys(proposal.values || {}).length || acceptedPhotos.length < proposal.photos.length)) {
    throw supplementError('Cần ghi lý do cho những thông tin hoặc ảnh chưa được chấp nhận.');
  }
  return 'ACCEPTED';
}

const hash = input => createHash('sha256').update(JSON.stringify(input)).digest('hex');
export const submissionId = (user, key) => hash([user.id, key.toLowerCase()]).slice(0, 24);
export function createIdentity(user, body) {
  const id = submissionId(user, body.requestId);
  const fingerprint = hash([body.equipmentId || null, body.equipmentName || null, body.observedOn, body.source,
    user.isNamedAccount ? null : body.reporterName || null, Object.entries(body.values).sort(([a], [b]) => a.localeCompare(b)),
    [...body.photos].sort()]);
  return { id, fingerprint };
}
