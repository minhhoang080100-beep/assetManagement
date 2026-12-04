import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import { getAttachmentAccessToken } from '../helpers/attachmentSession.js';
import { RELEASE_SYSTEM_ADMIN_USERNAME } from '../helpers/releaseAccounts.js';

export function canAccessReleasePilot(req, user) {
  return !req.app?.locals?.releaseAdminPilot || (
    user?.username === RELEASE_SYSTEM_ADMIN_USERNAME && user.role === 'ADMIN' && user.isActive === true
  );
}

export function normalizePasswordVersion(user) {
  const version = Number(user?.passwordVersion ?? 0);
  return Number.isInteger(version) && version >= 0 ? version : 0;
}

export function hasCurrentPasswordVersion(decoded, user) {
  return Number.isInteger(decoded?.passwordVersion)
    && decoded.passwordVersion === normalizePasswordVersion(user);
}

const authenticateToken = async (token, req, res, next, { allowPasswordChangeRequired = false } = {}) => {
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const currentUser = await User.findById(decoded.id)
      .select('username fullName role department isNamedAccount inventoryIdentityVersion isActive mustChangePassword passwordVersion approvalDelegation')
      .lean();
    if (!currentUser || currentUser.isActive === false) {
      return res.status(401).json({ message: 'Tài khoản không còn hoạt động. Vui lòng đăng nhập lại.' });
    }
    if (!canAccessReleasePilot(req, currentUser)) {
      return res.status(401).json({ message: 'Tài khoản chưa được mở quyền kiểm thử.' });
    }
    if (!hasCurrentPasswordVersion(decoded, currentUser)) {
      return res.status(401).json({
        code: 'SESSION_REVOKED',
        message: 'Phiên đăng nhập đã bị thu hồi. Vui lòng đăng nhập lại.',
      });
    }
    // Always authorize against the current database record, not stale JWT role data.
    req.user = {
      id: currentUser._id.toString(),
      username: currentUser.username,
      fullName: currentUser.fullName,
      isNamedAccount: currentUser.isNamedAccount === true,
      inventoryIdentityVersion: currentUser.inventoryIdentityVersion ?? 0,
      role: currentUser.role,
      department: currentUser.department,
      isActive: currentUser.isActive !== false,
      approvalDelegation: currentUser.role === 'DEPUTY_DIRECTOR'
        ? currentUser.approvalDelegation
        : undefined,
      mustChangePassword: currentUser.mustChangePassword !== false,
      passwordVersion: normalizePasswordVersion(currentUser),
    };
    if (req.user.mustChangePassword && !allowPasswordChangeRequired) {
      return res.status(403).json({
        code: 'PASSWORD_CHANGE_REQUIRED',
        message: 'Bạn phải đổi mật khẩu tạm thời trước khi sử dụng phần mềm.',
      });
    }
    return next();
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({ message: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.' });
    }
    return res.status(401).json({ message: 'Token không hợp lệ.' });
  }
};

/**
 * Middleware xác thực JWT Token.
 * Kiểm tra header Authorization: Bearer <token>
 * Nếu hợp lệ → gắn req.user, cho đi tiếp.
 * Nếu không → trả lỗi 401.
 */
const authMiddleware = async (req, res, next) => {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ message: 'Không có quyền truy cập. Vui lòng đăng nhập.' });
  }

  const token = authHeader.split(' ')[1];
  return authenticateToken(token, req, res, next);
};

const passwordChangeAuthMiddleware = async (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ message: 'Không có quyền truy cập. Vui lòng đăng nhập.' });
  }
  const token = authHeader.split(' ')[1];
  return authenticateToken(token, req, res, next, { allowPasswordChangeRequired: true });
};

/**
 * Attachment reads accept either the normal Bearer header or the HttpOnly
 * cookie issued at login. That cookie is scoped to /uploads only.
 */
const attachmentAuthMiddleware = async (req, res, next) => {
  const token = getAttachmentAccessToken(req.headers);
  if (!token) {
    return res.status(401).json({ message: 'Vui lòng đăng nhập để xem tài liệu đính kèm.' });
  }
  return authenticateToken(token, req, res, next);
};

/**
 * Middleware phân quyền (RBAC).
 * Kiểm tra xem req.user.role có nằm trong danh sách roles cho phép không.
 * Yêu cầu: Phải dùng sau authMiddleware.
 */
const authorizeRoles = (...allowedRoles) => {
  return (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ message: 'Lỗi 403: Bạn không có quyền thực hiện thao tác này.' });
    }
    next();
  };
};

export { attachmentAuthMiddleware, authMiddleware, authorizeRoles, passwordChangeAuthMiddleware };
export default authMiddleware;
