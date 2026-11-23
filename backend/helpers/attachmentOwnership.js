import AttachmentUpload from '../models/AttachmentUpload.js';
import { isHcth } from './accessControl.js';

const ATTACHMENT_PATH_PATTERN = /^\/uploads\/([A-Za-z0-9][A-Za-z0-9._-]{0,254})$/;

function attachmentError() {
  const error = new Error('Tệp đính kèm không hợp lệ hoặc không thuộc tài khoản/đơn vị hiện tại. Vui lòng tải tệp lên lại.');
  error.statusCode = 400;
  error.expose = true;
  return error;
}

export function parseRegisteredAttachmentPath(value) {
  const normalized = String(value || '').trim();
  if (!normalized) return null;
  const match = normalized.match(ATTACHMENT_PATH_PATTERN);
  if (!match) throw attachmentError();
  return { path: normalized, filename: match[1] };
}

export function canUseRegisteredUpload(
  user,
  upload,
  { requiredDepartment, requireHcthUpload = false } = {},
) {
  if (!user || !upload) return false;

  const uploadDepartment = String(upload.uploadedDepartment || '').trim();
  const targetDepartment = String(requiredDepartment || '').trim();
  if (requireHcthUpload && upload.uploadedAsHcth !== true) return false;
  if (targetDepartment && uploadDepartment !== targetDepartment) return false;

  // HCTH documents (draft notices, quotations, contracts and acceptance
  // records) may be handed over to another HCTH operator, never to an
  // ordinary account that merely shares the same department label.
  if (upload.uploadedAsHcth) return isHcth(user);

  // Colleagues in the same organizational unit may finish each other's work,
  // but a path from another department can never be claimed by a new entity.
  const userDepartment = String(user.department || '').trim();
  return Boolean(userDepartment) && userDepartment === uploadDepartment;
}

export async function assertOwnedAttachmentPaths(
  user,
  values,
  {
    allowExisting = [],
    session,
    requiredDepartment,
    requireHcthUpload = false,
  } = {},
) {
  const existing = new Set(
    allowExisting
      .map((value) => String(value || '').trim())
      .filter(Boolean),
  );
  const parsed = [];
  for (const value of values || []) {
    const candidate = parseRegisteredAttachmentPath(value);
    if (candidate && !existing.has(candidate.path)) parsed.push(candidate);
  }
  if (parsed.length === 0) return;

  const unique = [...new Map(parsed.map((item) => [item.filename, item])).values()];
  let query = AttachmentUpload.find({ _id: { $in: unique.map((item) => item.filename) } }).lean();
  if (session) query = query.session(session);
  const uploads = await query.exec();
  const byFilename = new Map(uploads.map((upload) => [String(upload._id), upload]));

  for (const candidate of unique) {
    const upload = byFilename.get(candidate.filename);
    if (!upload || upload.path !== candidate.path || !canUseRegisteredUpload(user, upload, {
      requiredDepartment,
      requireHcthUpload,
    })) {
      throw attachmentError();
    }
  }
}

export const attachmentOwnershipInternals = {
  ATTACHMENT_PATH_PATTERN,
};
