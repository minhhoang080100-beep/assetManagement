import { Router } from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcrypt';
import User from '../models/User.js';
import { authMiddleware, canAccessReleasePilot, normalizePasswordVersion, passwordChangeAuthMiddleware } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { loginRateLimit } from '../middleware/rateLimit.js';
import { changePasswordSchema, loginSchema } from '../helpers/schemas.js';
import { rejectInvalidLogin } from '../helpers/loginSecurity.js';
import { withTransactionalAudit } from '../helpers/transactionalAudit.js';
import {
  ATTACHMENT_COOKIE_NAME,
  getAttachmentCookieClearOptions,
  getAttachmentCookieOptions,
  isSecureRequest,
} from '../helpers/attachmentSession.js';

const router = Router();
const SALT_ROUNDS = 12;
// Valid cost-12 hash used only to keep missing-user failures on the same bcrypt
// path as invalid/locked accounts. It does not correspond to a real account.
const INVALID_LOGIN_PASSWORD_HASH = '$2b$12$LB5dZ5rIS.A84MuugqZh6ud6ZAOJ/BsL/Ny1idHGWgxOPq9OlNwgK';

function httpError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode, expose: true });
}

function passwordVersionFilter(version) {
  if (version === 0) {
    return { $or: [{ passwordVersion: 0 }, { passwordVersion: { $exists: false } }] };
  }
  return { passwordVersion: version };
}

// POST /api/auth/login
router.post('/login', loginRateLimit, validateBody(loginSchema), async (req, res, next) => {
  try {
    // A new login attempt must not retain a previous attachment session.
    res.clearCookie(
      ATTACHMENT_COOKIE_NAME,
      getAttachmentCookieClearOptions(process.env, isSecureRequest(req)),
    );
    const { username, password } = req.body;
    const user = await User.findOne({ username: username.toLowerCase() });
    const isMatch = await bcrypt.compare(password, user?.password || INVALID_LOGIN_PASSWORD_HASH);
    if (!user || user.isActive === false || !isMatch || !canAccessReleasePilot(req, user)) {
      return rejectInvalidLogin(res);
    }

    const passwordVersion = normalizePasswordVersion(user);
    const mustChangePassword = user.mustChangePassword !== false;
    const token = jwt.sign(
      { id: user._id, passwordVersion },
      process.env.JWT_SECRET,
      { expiresIn: '1d' }
    );

    if (!mustChangePassword) {
      res.cookie(
        ATTACHMENT_COOKIE_NAME,
        token,
        getAttachmentCookieOptions(process.env, isSecureRequest(req)),
      );
    }
    res.json({
      token,
      user: {
        username: user.username,
        fullName: user.fullName,
        role: user.role,
        department: user.department,
        mustChangePassword,
        approvalDelegation: user.role === 'DEPUTY_DIRECTOR' ? user.approvalDelegation : undefined,
      },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/auth/me
// Always returns the current database-backed identity so the frontend never
// relies on a stale role/department/delegation snapshot from localStorage.
router.get('/me', authMiddleware, async (req, res, next) => {
  try {
    const user = await User.findById(req.user.id)
      .select('username fullName role department approvalDelegation mustChangePassword isActive')
      .lean();
    if (!user || user.isActive === false) {
      return res.status(401).json({ message: 'Tài khoản không còn hoạt động. Vui lòng đăng nhập lại.' });
    }
    return res.json({
      username: user.username,
      fullName: user.fullName,
      role: user.role,
      department: user.department,
      mustChangePassword: user.mustChangePassword !== false,
      approvalDelegation: user.role === 'DEPUTY_DIRECTOR' ? user.approvalDelegation : undefined,
    });
  } catch (error) {
    return next(error);
  }
});

// POST /api/auth/change-password
// This is the only authenticated endpoint allowed while mustChangePassword is true.
router.post('/change-password', passwordChangeAuthMiddleware, validateBody(changePasswordSchema), async (req, res, next) => {
  try {
    await withTransactionalAudit(async ({ session, audit }) => {
      const user = await User.findById(req.user.id)
        .select('username password passwordVersion isActive')
        .session(session)
        .lean();
      if (!user || user.isActive === false) {
        throw httpError(401, 'Tài khoản không còn hoạt động. Vui lòng đăng nhập lại.');
      }

      const currentVersion = normalizePasswordVersion(user);
      if (currentVersion !== req.user.passwordVersion) {
        throw httpError(409, 'Mật khẩu đã được thay đổi trong một phiên khác. Vui lòng đăng nhập lại.');
      }
      const currentPasswordMatches = await bcrypt.compare(req.body.currentPassword, user.password);
      if (!currentPasswordMatches) throw httpError(400, 'Mật khẩu hiện tại không đúng.');
      if (await bcrypt.compare(req.body.newPassword, user.password)) {
        throw httpError(400, 'Mật khẩu mới phải khác mật khẩu hiện tại.');
      }

      const newHash = await bcrypt.hash(req.body.newPassword, SALT_ROUNDS);
      const result = await User.updateOne(
        {
          _id: user._id,
          password: user.password,
          ...passwordVersionFilter(currentVersion),
        },
        {
          $set: {
            password: newHash,
            mustChangePassword: false,
            passwordChangedAt: new Date(),
          },
          $inc: { passwordVersion: 1 },
        },
        { session },
      );
      if (result.modifiedCount !== 1) {
        throw httpError(409, 'Mật khẩu đã được thay đổi trong một phiên khác. Vui lòng đăng nhập lại.');
      }
      await audit({
        action: 'ĐỔI MẬT KHẨU',
        entity: 'Tài khoản',
        entityId: user.username,
        user: user.username,
        details: 'Người dùng đã đổi mật khẩu và thu hồi các phiên cũ.',
      });
    });

    res.clearCookie(
      ATTACHMENT_COOKIE_NAME,
      getAttachmentCookieClearOptions(process.env, isSecureRequest(req)),
    );
    return res.json({ message: 'Đã đổi mật khẩu. Vui lòng đăng nhập lại.' });
  } catch (error) {
    return next(error);
  }
});

// POST /api/auth/attachment-session
// Re-issues the path-scoped cookie for users whose Bearer session survived a
// frontend deployment. No password or token is returned by this endpoint.
router.post('/attachment-session', authMiddleware, (req, res) => {
  const token = req.headers.authorization.split(' ')[1];
  res.cookie(
    ATTACHMENT_COOKIE_NAME,
    token,
    getAttachmentCookieOptions(process.env, isSecureRequest(req)),
  );
  return res.status(204).end();
});

// POST /api/auth/logout
router.post('/logout', (req, res) => {
  res.clearCookie(
    ATTACHMENT_COOKIE_NAME,
    getAttachmentCookieClearOptions(process.env, isSecureRequest(req)),
  );
  return res.status(204).end();
});

export default router;
