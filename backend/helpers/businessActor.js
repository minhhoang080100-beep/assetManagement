import User from '../models/User.js';
import { passwordVersionFilter } from './passwordVersion.js';

// Order this business write against changes to the signing account or its department.
export async function lockBusinessActor(user, session, { checkIdentity = false } = {}) {
  const identity = checkIdentity
    ? { isNamedAccount: user.isNamedAccount ? true : { $ne: true }, ...(user.isNamedAccount && { fullName: user.fullName }) }
    : {};
  const result = await User.updateOne({ _id: user.id, username: user.username, role: user.role, department: user.department,
    isActive: { $ne: false }, mustChangePassword: false, ...passwordVersionFilter(user.passwordVersion), ...identity },
  { $inc: { approvalAuthorityRevision: 1 } }, { session, timestamps: false });
  if (!result.matchedCount) throw Object.assign(new Error('Tài khoản hoặc quyền xử lý vừa thay đổi. Vui lòng tải lại.'), { statusCode: 403 });
}
