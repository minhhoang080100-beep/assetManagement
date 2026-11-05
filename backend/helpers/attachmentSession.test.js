import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ATTACHMENT_COOKIE_NAME,
  ATTACHMENT_SESSION_MAX_AGE_MS,
  getAttachmentAccessToken,
  getAttachmentCookieClearOptions,
  getAttachmentCookieOptions,
  isAllowedAttachmentPath,
  isSecureRequest,
  readCookie,
} from './attachmentSession.js';

test('attachment cookie is HttpOnly and restricted to the upload path', () => {
  assert.deepEqual(getAttachmentCookieOptions({ NODE_ENV: 'development' }), {
    httpOnly: true,
    secure: false,
    sameSite: 'lax',
    path: '/uploads',
    maxAge: ATTACHMENT_SESSION_MAX_AGE_MS,
  });
});

test('production attachment cookie supports a separate frontend origin safely', () => {
  const options = getAttachmentCookieOptions({ NODE_ENV: 'production' });
  assert.equal(options.httpOnly, true);
  assert.equal(options.secure, true);
  assert.equal(options.sameSite, 'none');
  assert.equal(options.path, '/uploads');
});

test('HTTPS proxy requests receive cross-site secure cookie defaults', () => {
  assert.equal(isSecureRequest({ headers: { 'x-forwarded-proto': 'https, http' } }), true);
  const options = getAttachmentCookieOptions({ NODE_ENV: 'development' }, true);
  assert.equal(options.sameSite, 'none');
  assert.equal(options.secure, true);
});

test('clear options match cookie scope and omit maxAge', () => {
  const options = getAttachmentCookieClearOptions({ NODE_ENV: 'development' });
  assert.equal(options.path, '/uploads');
  assert.equal(options.sameSite, 'lax');
  assert.equal('maxAge' in options, false);
});

test('cookie parser handles encoded values and rejects malformed encoding', () => {
  assert.equal(
    readCookie(`other=1; ${ATTACHMENT_COOKIE_NAME}=jwt%2Etoken%2Evalue`, ATTACHMENT_COOKIE_NAME),
    'jwt.token.value',
  );
  assert.equal(readCookie(`${ATTACHMENT_COOKIE_NAME}=%E0%A4%A`, ATTACHMENT_COOKIE_NAME), null);
  assert.equal(readCookie('', ATTACHMENT_COOKIE_NAME), null);
});

test('attachment auth accepts bearer or scoped cookie and rejects malformed bearer', () => {
  assert.equal(
    getAttachmentAccessToken({ authorization: 'Bearer header-token' }),
    'header-token',
  );
  assert.equal(
    getAttachmentAccessToken({ cookie: `${ATTACHMENT_COOKIE_NAME}=cookie-token` }),
    'cookie-token',
  );
  assert.equal(
    getAttachmentAccessToken({
      authorization: 'Basic unexpected',
      cookie: `${ATTACHMENT_COOKIE_NAME}=cookie-token`,
    }),
    null,
  );
});

test('attachment path only permits a single safe image or PDF filename', () => {
  assert.equal(isAllowedAttachmentPath('/1720000000000-acde1234.pdf'), true);
  assert.equal(isAllowedAttachmentPath('/photo.JPEG'), true);
  assert.equal(isAllowedAttachmentPath('/nested/file.pdf'), false);
  assert.equal(isAllowedAttachmentPath('/..%2Fsecret.pdf'), false);
  assert.equal(isAllowedAttachmentPath('/payload.html'), false);
  assert.equal(isAllowedAttachmentPath('/.hidden.pdf'), false);
});
