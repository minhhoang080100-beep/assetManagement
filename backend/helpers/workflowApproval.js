import User from '../models/User.js';
import { APPROVAL_SCOPES, canUserApproveScope } from './delegation.js';
import { passwordVersionFilter } from './passwordVersion.js';

export { APPROVAL_SCOPES };

export function workflowApproverFilter(jwtUser, scope, at = new Date()) {
  if (!APPROVAL_SCOPES.includes(scope) || !['DIRECTOR', 'DEPUTY_DIRECTOR'].includes(jwtUser?.role)
    || !Number.isInteger(jwtUser.passwordVersion) || jwtUser.passwordVersion < 0) {
    return null;
  }
  const filter = {
    _id: jwtUser.id,
    role: jwtUser.role,
    isActive: { $ne: false },
    mustChangePassword: false,
    ...passwordVersionFilter(jwtUser.passwordVersion),
  };
  if (jwtUser.role === 'DEPUTY_DIRECTOR') {
    Object.assign(filter, {
      'approvalDelegation.isActive': true,
      'approvalDelegation.reference': { $type: 'string', $regex: /\S/ },
      'approvalDelegation.validFrom': { $type: 'date', $lte: at },
      'approvalDelegation.validUntil': { $type: 'date', $gte: at },
      'approvalDelegation.scopes': scope,
    });
  }
  return filter;
}

/**
 * Validate approval authority against the current user record instead of the
 * potentially stale JWT. DIRECTOR always has authority. Deputy authority is
 * fail-closed unless the current database record has a complete, current,
 * scope-specific delegation.
 */
export async function canApproveWorkflow(jwtUser, scope, { session } = {}) {
  const filter = workflowApproverFilter(jwtUser, scope);
  if (!filter) return false;
  // Inside an approval transaction, claim the current authority record with a
  // harmless revision increment. Any concurrent role/delegation change writes
  // the same User document and must conflict/retry, closing the stale-read race.
  let query = session
    ? User.findOneAndUpdate(
      filter,
      { $inc: { approvalAuthorityRevision: 1 } },
      { returnDocument: 'after', session, timestamps: false },
    )
    : User.findOne(filter);
  query = query.select('role isActive approvalDelegation').lean();
  const account = await query;
  if (!account || account.isActive === false || account.role !== jwtUser.role) return false;
  return canUserApproveScope(account, scope);
}

export function requireWorkflowApprover(scope) {
  return async (req, res, next) => {
    try {
      if (!APPROVAL_SCOPES.includes(scope)) {
        return res.status(500).json({ message: 'Phạm vi phê duyệt không hợp lệ.' });
      }
      if (!(await canApproveWorkflow(req.user, scope))) {
        return res.status(403).json({
          message: req.user?.role === 'DEPUTY_DIRECTOR'
            ? 'Phó Tổng giám đốc chưa có ủy quyền còn hiệu lực cho nghiệp vụ này.'
            : 'Bạn không có thẩm quyền phê duyệt nghiệp vụ này.',
        });
      }
      next();
    } catch (error) {
      next(error);
    }
  };
}
