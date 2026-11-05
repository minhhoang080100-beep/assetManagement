export const ATTACHMENT_COOKIE_NAME = 'asset_attachment_session';
export const ATTACHMENT_SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * This cookie is deliberately scoped to /uploads, so it can authenticate
 * read-only attachments without becoming an ambient credential for JSON APIs.
 */
export const isSecureRequest = (req) => {
  if (req?.secure === true) return true;
  const forwardedProtocol = req?.headers?.['x-forwarded-proto'];
  const protocol = Array.isArray(forwardedProtocol) ? forwardedProtocol[0] : forwardedProtocol;
  return typeof protocol === 'string' && protocol.split(',')[0].trim().toLowerCase() === 'https';
};

export const getAttachmentCookieOptions = (env = process.env, secureRequest = false) => {
  const isProduction = env.NODE_ENV === 'production';
  const sameSite = isProduction || secureRequest ? 'none' : 'lax';

  return {
    httpOnly: true,
    secure: isProduction || secureRequest || sameSite === 'none',
    sameSite,
    path: '/uploads',
    maxAge: ATTACHMENT_SESSION_MAX_AGE_MS,
  };
};

export const getAttachmentCookieClearOptions = (env = process.env, secureRequest = false) => {
  const { maxAge, ...options } = getAttachmentCookieOptions(env, secureRequest);
  return options;
};

export const readCookie = (cookieHeader, name) => {
  if (typeof cookieHeader !== 'string' || !cookieHeader || !name) return null;

  for (const entry of cookieHeader.split(';')) {
    const separatorIndex = entry.indexOf('=');
    if (separatorIndex < 0) continue;

    const key = entry.slice(0, separatorIndex).trim();
    if (key !== name) continue;

    const value = entry.slice(separatorIndex + 1).trim();
    try {
      return decodeURIComponent(value);
    } catch {
      return null;
    }
  }

  return null;
};

export const getAttachmentAccessToken = (headers = {}) => {
  const authorization = Array.isArray(headers.authorization)
    ? headers.authorization[0]
    : headers.authorization;

  // Do not silently fall back to a browser cookie when a caller supplied an
  // explicitly malformed Authorization header.
  if (typeof authorization === 'string' && authorization.trim()) {
    const match = authorization.trim().match(/^Bearer\s+([^\s]+)$/i);
    return match?.[1] || null;
  }

  return readCookie(headers.cookie, ATTACHMENT_COOKIE_NAME);
};

const ATTACHMENT_PATH_PATTERN = /^\/[A-Za-z0-9][A-Za-z0-9._-]*\.(?:jpe?g|png|webp|gif|pdf)$/i;

export const isAllowedAttachmentPath = (requestPath) => {
  if (typeof requestPath !== 'string') return false;
  try {
    return ATTACHMENT_PATH_PATTERN.test(decodeURIComponent(requestPath));
  } catch {
    return false;
  }
};
