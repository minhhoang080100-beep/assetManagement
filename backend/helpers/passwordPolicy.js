export const BCRYPT_MAX_PASSWORD_BYTES = 72;

export function passwordByteLength(value) {
  return Buffer.byteLength(String(value ?? ''), 'utf8');
}

export function isBcryptSafePassword(value) {
  return typeof value === 'string'
    && passwordByteLength(value) <= BCRYPT_MAX_PASSWORD_BYTES;
}

export function assertBcryptSafePassword(value) {
  if (!isBcryptSafePassword(value)) {
    throw new Error(`Mật khẩu không được vượt quá ${BCRYPT_MAX_PASSWORD_BYTES} byte UTF-8.`);
  }
  return value;
}
