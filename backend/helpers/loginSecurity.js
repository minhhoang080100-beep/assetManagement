export const INVALID_LOGIN_STATUS = 401;
export const INVALID_LOGIN_MESSAGE = 'Sai tên đăng nhập hoặc mật khẩu';

export function rejectInvalidLogin(res) {
  return res.status(INVALID_LOGIN_STATUS).json({ message: INVALID_LOGIN_MESSAGE });
}
