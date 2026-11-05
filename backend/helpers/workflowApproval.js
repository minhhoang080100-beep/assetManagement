import User from '../models/User.js';

export const APPROVAL_SCOPES = ['PROCUREMENT', 'REPAIR', 'MAINTENANCE', 'DISPOSAL'];

export function isDeputyLegacyCompatibilityEnabled() {
  return process.env.DEPUTY_APPROVAL_LEGACY_COMPAT === 'true';
}

function isWithinDelegationWindow(delegation, now = new Date()) {
  if (!delegation?.isActive) return false;
  if (delegation.validFrom && new Date(delegation.validFrom) > now) return false;
  if (delegation.validUntil && new Date(delegation.validUntil) < now) return false;
  return true;
}

/**
 * Validate approval authority against the current user record instead of the
 * potentially stale JWT. DIRECTOR always has authority. Existing deputy
 * accounts without delegation metadata remain compatible until the migration
 * switch is disabled.
 */
export async function canApproveWorkflow(jwtUser, scope) {
  if (!['DIRECTOR', 'DEPUTY_DIRECTOR'].includes(jwtUser?.role)) return false;
  const account = await User.findById(jwtUser.id).select('role isActive approvalDelegation').lean();
  if (!account || account.isActive === false || account.role !== jwtUser.role) return false;
  if (account.role === 'DIRECTOR') return true;

  const delegation = account.approvalDelegation;
  const hasMetadata = Boolean(
    delegation
    && (delegation.isActive === true
      || delegation.validFrom
      || delegation.validUntil
      || delegation.reference
      || delegation.scopes?.length),
  );

  if (!hasMetadata) return isDeputyLegacyCompatibilityEnabled();
  return isWithinDelegationWindow(delegation)
    && Array.isArray(delegation.scopes)
    && delegation.scopes.includes(scope);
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
