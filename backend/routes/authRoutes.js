import { Router } from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcrypt';
import User from '../models/User.js';
import { authMiddleware } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { loginSchema } from '../helpers/schemas.js';
import {
  ATTACHMENT_COOKIE_NAME,
  getAttachmentCookieClearOptions,
  getAttachmentCookieOptions,
  isSecureRequest,
} from '../helpers/attachmentSession.js';

const router = Router();

// POST /api/auth/login
router.post('/login', validateBody(loginSchema), async (req, res, next) => {
  try {
    // A new login attempt must not retain a previous attachment session.
    res.clearCookie(
      ATTACHMENT_COOKIE_NAME,
      getAttachmentCookieClearOptions(process.env, isSecureRequest(req)),
    );
    const { username, password } = req.body;
    const user = await User.findOne({ username: username.toLowerCase() });

    if (!user) {
      return res.status(401).json({ message: 'Sai tên đăng nhập hoặc mật khẩu' });
    }
    if (user.isActive === false) {
      return res.status(403).json({ message: 'Tài khoản đã bị khóa. Vui lòng liên hệ quản trị viên.' });
    }

    // So sánh mật khẩu đã hash bằng bcrypt
    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(401).json({ message: 'Sai tên đăng nhập hoặc mật khẩu' });
    }

    const token = jwt.sign(
      { id: user._id, username: user.username, role: user.role, department: user.department },
      process.env.JWT_SECRET,
      { expiresIn: '1d' }
    );

    res.cookie(
      ATTACHMENT_COOKIE_NAME,
      token,
      getAttachmentCookieOptions(process.env, isSecureRequest(req)),
    );
    res.json({
      token,
      user: {
        username: user.username,
        fullName: user.fullName,
        role: user.role,
        department: user.department,
        approvalDelegation: user.role === 'DEPUTY_DIRECTOR' ? user.approvalDelegation : undefined,
      },
    });
  } catch (error) {
    next(error);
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
