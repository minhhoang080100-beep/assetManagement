// Bind requests and open forms to the account that loaded this document.
// Storage is shared across tabs and can change before a storage event arrives.
export const pageToken = localStorage.getItem('token');

export function sessionChanged() {
  return localStorage.getItem('token') !== pageToken;
}

export function assertPageSession() {
  if (sessionChanged()) throw new Error('Phiên đăng nhập đã thay đổi. Vui lòng mở lại thao tác.');
}

export function replaceSession(token: string | null) {
  assertPageSession();
  if (token) localStorage.setItem('token', token);
  else localStorage.removeItem('token');
  localStorage.removeItem('user');
  // Discard the previous account's in-memory queries and draft forms.
  window.location.reload();
}
