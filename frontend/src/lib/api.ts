import type { AuthUser } from './types';
import { assertPageSession, pageToken, replaceSession } from './pageSession';

/**
 * Centralized API Service
 * - Base URL từ biến môi trường VITE_API_URL
 * - Tự động gắn JWT token vào header Authorization
 * - Xử lý lỗi 401 của phiên hiện tại
 * - Hỗ trợ upload file (multipart/form-data)
 */

const configuredBaseUrl = String(import.meta.env.VITE_API_URL || '').trim().replace(/\/+$/, '');
if (import.meta.env.PROD && !configuredBaseUrl) {
  throw new Error('Thiếu VITE_API_URL trong cấu hình build production.');
}
if (configuredBaseUrl && !/^https?:\/\//i.test(configuredBaseUrl)) {
  throw new Error('VITE_API_URL phải là URL http hoặc https hợp lệ.');
}
const BASE_URL = import.meta.env.DEV ? '' : configuredBaseUrl;

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export function isReleaseMaintenance(error: unknown): boolean {
  return error instanceof ApiError && error.status === 503 && error.code === 'RELEASE_MAINTENANCE';
}

function getHeaders(hasBody: boolean = false): HeadersInit {
  const headers: HeadersInit = {};
  if (pageToken) {
    headers['Authorization'] = `Bearer ${pageToken}`;
  }
  if (hasBody) {
    headers['Content-Type'] = 'application/json';
  }
  return headers;
}

function handleUnauthorized(res: Response): void {
  assertPageSession();
  if (res.status === 401 && pageToken) {
    void api.logout().catch(() => undefined);
    replaceSession(null);
  }
}

async function request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  assertPageSession();
  const res = await fetch(`${BASE_URL}${endpoint}`, options);

  if (!res.ok) {
    handleUnauthorized(res);
    const errorData = await res.json().catch(() => ({ message: 'Lỗi không xác định' }));
    throw new ApiError(errorData.message || `HTTP ${res.status}`, res.status, errorData.code);
  }

  const data = await res.json();
  assertPageSession();
  return data;
}

const api = {
  checkLoginAvailability: async (): Promise<void> => {
    const res = await fetch(`${BASE_URL}/health/ready`, { cache: 'no-store' });
    const health = await res.json().catch(() => ({}));
    if (health.maintenance === true) {
      throw new ApiError('Hệ thống đang bảo trì. Vui lòng quay lại sau.', 503, 'RELEASE_MAINTENANCE');
    }
    if (!res.ok || health.status !== 'ready') {
      throw new ApiError('Máy chủ chưa sẵn sàng. Vui lòng thử lại sau.', res.status);
    }
  },

  get: <T = unknown>(endpoint: string) =>
    request<T>(endpoint, {
      method: 'GET',
      headers: getHeaders(),
    }),

  post: <T = unknown, TBody = unknown>(endpoint: string, data: TBody) =>
    request<T>(endpoint, {
      method: 'POST',
      headers: getHeaders(true),
      body: JSON.stringify(data),
    }),

  put: <T = unknown, TBody = unknown>(endpoint: string, data: TBody) =>
    request<T>(endpoint, {
      method: 'PUT',
      headers: getHeaders(true),
      body: JSON.stringify(data),
    }),

  patch: <T = unknown, TBody = unknown>(endpoint: string, data: TBody) =>
    request<T>(endpoint, {
      method: 'PATCH',
      headers: getHeaders(true),
      body: JSON.stringify(data),
    }),

  delete: <T = unknown>(endpoint: string, data?: unknown) =>
    request<T>(endpoint, {
      method: 'DELETE',
      headers: getHeaders(data !== undefined),
      body: data === undefined ? undefined : JSON.stringify(data),
    }),

  /**
   * Upload file — sử dụng multipart/form-data.
   * Không set Content-Type header để browser tự thêm boundary.
   */
  upload: async <T = unknown>(endpoint: string, formData: FormData): Promise<T> => {
    // Không set Content-Type — fetch tự thêm multipart/form-data + boundary
    return request<T>(endpoint, {
      method: 'POST',
      headers: getHeaders(),
      body: formData,
    });
  },

  /**
   * Login đặc biệt — không cần token
   */
  login: async (username: string, password: string): Promise<{
    token: string;
    user: AuthUser & { mustChangePassword?: boolean };
  }> => {
    assertPageSession();
    const res = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ username, password }),
    });
    const data = await res.json();
    assertPageSession();
    if (!res.ok) {
      throw new ApiError(data.message || 'Đăng nhập thất bại', res.status, data.code);
    }
    return data;
  },

  /** Rotate a temporary password without persisting its short-lived JWT. */
  changePassword: async (
    currentPassword: string,
    newPassword: string,
    token: string,
  ): Promise<{ message: string }> => {
    assertPageSession();
    const res = await fetch(`${BASE_URL}/api/auth/change-password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      credentials: 'include',
      body: JSON.stringify({ currentPassword, newPassword }),
    });
    const data = await res.json().catch(() => ({ message: 'Không thể đổi mật khẩu.' }));
    assertPageSession();
    if (!res.ok) {
      throw new ApiError(data.message || `HTTP ${res.status}`, res.status, data.code);
    }
    return data;
  },

  /** Clear the HttpOnly session used only for protected attachment links. */
  logout: async (): Promise<void> => {
    assertPageSession();
    const res = await fetch(`${BASE_URL}/api/auth/logout`, {
      method: 'POST',
      credentials: 'include',
      keepalive: true,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
  },

  /** Restore protected attachment links after a frontend reload/deployment. */
  refreshAttachmentSession: async (): Promise<void> => {
    assertPageSession();
    const res = await fetch(`${BASE_URL}/api/auth/attachment-session`, {
      method: 'POST',
      headers: getHeaders(),
      credentials: 'include',
    });
    if (!res.ok) {
      handleUnauthorized(res);
      const data = await res.json().catch(() => ({}));
      throw new ApiError(data.message || `HTTP ${res.status}`, res.status, data.code);
    }
  },

  /**
   * Open a protected attachment with the normal Bearer token. This does not
   * depend on third-party cookies when frontend and backend use different
   * origins (for example Vercel + Render).
   */
  openAttachment: async (attachmentPath: string): Promise<void> => {
    assertPageSession();
    if (!/^\/uploads\/[A-Za-z0-9][A-Za-z0-9._-]*\.(?:jpe?g|png|webp|gif|pdf)$/i.test(attachmentPath)) {
      throw new Error('Đường dẫn tài liệu không hợp lệ.');
    }

    const previewWindow = window.open('about:blank', '_blank');
    if (previewWindow) {
      previewWindow.opener = null;
      previewWindow.document.title = 'Đang tải tài liệu';
      previewWindow.document.body.textContent = 'Đang tải tài liệu an toàn…';
    }

    try {
      const res = await fetch(`${BASE_URL}${attachmentPath}`, {
        method: 'GET',
        headers: getHeaders(),
      });
      if (!res.ok) {
        handleUnauthorized(res);
        const errorData = await res.json().catch(() => ({ message: 'Không thể mở tài liệu.' }));
        throw new Error(errorData.message || `HTTP ${res.status}`);
      }
      const blob = await res.blob();
      assertPageSession();
      const blobUrl = URL.createObjectURL(blob);
      if (previewWindow) {
        previewWindow.location.replace(blobUrl);
      } else {
        const link = document.createElement('a');
        link.href = blobUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.click();
      }
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
    } catch (error) {
      previewWindow?.close();
      throw error;
    }
  },
};

export default api;
