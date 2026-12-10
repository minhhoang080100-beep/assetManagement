import { Router } from 'express';
import { passwordVersionFilter } from '../helpers/passwordVersion.js';
import bcrypt from 'bcrypt';
import User from '../models/User.js';
import Equipment from '../models/Equipment.js';
import { inventoryDepartments } from '../helpers/inventoryDepartments.js';
import { authMiddleware, authorizeRoles } from '../middleware/auth.js';
import { validateBody } from '../middleware/validate.js';
import { createUserSchema, deleteUserSchema, resetUserPasswordSchema, updateUserSchema } from '../helpers/schemas.js';
import { accountAccessSnapshot, describeAccessChange } from '../helpers/accountAccessAudit.js';
import { normalizeDelegation } from '../helpers/delegation.js';
import { withTransactionalAudit } from '../helpers/transactionalAudit.js';
import {
  activeAdminFilter,
  activeHcthFilter,
  activeWorkflowApproverFilter,
  removedWorkflowApprovalScopes,
  removesActiveAdmin,
  removesActiveDirector,
  removesActiveHcth,
  withAdminMutationGuard,
} from '../helpers/adminMutationGuard.js';

const router = Router();
const SALT_ROUNDS = 12;

router.get('/departments', authMiddleware, authorizeRoles('ADMIN'), async (_req, res, next) => {
  try {
    const owners = await Equipment.distinct('department', { archivedAt: null });
    const departments = await inventoryDepartments(owners);
    res.json([...departments].sort((a, b) => a.localeCompare(b, 'vi')));
  } catch (error) { next(error); }
});

function publicUserQuery() {
  return User.find().select('-password -passwordVersion').sort({ role: 1, department: 1, username: 1 });
}

function normalizedPasswordVersion(user) {
  const version = Number(user?.passwordVersion ?? 0);
  return Number.isInteger(version) && version >= 0 ? version : 0;
}

function isSelf(req, user) {
  return String(req.user.id) === String(user._id);
}

function canAssignIndividual(role) {
  return role === 'USER' || role === 'MANAGER';
}

function httpError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode, expose: true });
}

function checkUserVersion(user, expectedUpdatedAt) {
  if (expectedUpdatedAt === undefined) return;
  const expectedTime = expectedUpdatedAt === null ? null : Date.parse(expectedUpdatedAt);
  if ((user.updatedAt?.getTime() ?? null) !== expectedTime) {
    throw httpError(409, 'Tài khoản vừa thay đổi. Hãy tải lại thông tin trước khi tiếp tục.');
  }
}

function updateMayAffectOperationalRoles(body) {
  return body.isActive !== undefined
    || body.role !== undefined
    || body.approvalDelegation !== undefined;
}

function withAuditedUserMutation(actor, work, { guardOperationalRoles = false } = {}) {
  return withTransactionalAudit(
    async (context) => {
      const claim = await User.updateOne({
        _id: actor.id, role: 'ADMIN', isActive: { $ne: false }, mustChangePassword: false,
        ...passwordVersionFilter(actor.passwordVersion),
      }, { $inc: { approvalAuthorityRevision: 1 } }, { session: context.session, timestamps: false });
      if (claim.matchedCount !== 1) throw httpError(403, 'Quyền quản trị hoặc phiên đăng nhập đã thay đổi.');
      return work(context);
    },
    guardOperationalRoles ? { runTransaction: withAdminMutationGuard } : {},
  );
}

async function assertOperationalRoleInvariants(user, changes, session, at = new Date()) {
  const removesAdmin = removesActiveAdmin(user, changes);
  const removesHcth = removesActiveHcth(user, changes);
  const removesDirector = removesActiveDirector(user, changes);
  const removedApprovalScopes = removedWorkflowApprovalScopes(user, changes, at);
  if ((removesAdmin || removesHcth || removesDirector || removedApprovalScopes.length > 0) && !session) {
    throw httpError(503, 'Thao tác thay đổi vai trò vận hành bắt buộc phải chạy trong transaction.');
  }

  if (removesAdmin) {
    const activeAdminCount = await User.countDocuments(activeAdminFilter()).session(session);
    if (activeAdminCount <= 1) {
      throw httpError(400, 'Phải giữ lại ít nhất một tài khoản ADMIN đang hoạt động.');
    }
  }

  if (removesHcth) {
    const activeHcthCount = await User.countDocuments(activeHcthFilter()).session(session);
    if (activeHcthCount <= 1) {
      throw httpError(400, 'Phải giữ lại ít nhất một tài khoản HCTH đang hoạt động.');
    }
  }

  if (removesDirector) {
    const directors = await User.countDocuments({ role: 'DIRECTOR', isActive: { $ne: false } }).session(session);
    if (directors <= 1) throw httpError(400, 'Phải giữ lại ít nhất một Tổng giám đốc đang hoạt động để duyệt hợp đồng mua sắm.');
  }

  const scopeLabels = {
    PROCUREMENT: 'mua sắm',
    REPAIR: 'sửa chữa',
    MAINTENANCE: 'bảo dưỡng',
    DISPOSAL: 'thanh lý',
  };
  for (const scope of removedApprovalScopes) {
    const activeApproverCount = await User.countDocuments(
      activeWorkflowApproverFilter(scope, at),
    ).session(session);
    if (activeApproverCount <= 1) {
      throw httpError(
        400,
        `Phải giữ lại ít nhất một Tổng giám đốc đang hoạt động hoặc Phó Tổng giám đốc có ủy quyền ${scopeLabels[scope]} còn hiệu lực.`,
      );
    }
  }
}

async function updateManagedUser(req, session) {
  const query = User.findById(req.params.id);
  if (session) query.session(session);
  const user = await query;
  if (!user) throw httpError(404, 'Không tìm thấy tài khoản.');
  checkUserVersion(user, req.body.expectedUpdatedAt);

  if (isSelf(req, user) && req.body.isActive === false) {
    throw httpError(400, 'Không được tự khóa tài khoản đang đăng nhập.');
  }
  if (isSelf(req, user) && req.body.role && req.body.role !== 'ADMIN') {
    throw httpError(400, 'Không được tự hạ quyền ADMIN của tài khoản đang đăng nhập.');
  }
  if (user.role !== 'DEPUTY_DIRECTOR'
    && req.body.role === 'DEPUTY_DIRECTOR'
    && !req.body.approvalDelegation) {
    throw httpError(400, 'Khi chuyển sang PTGĐ phải khai báo mới hồ sơ ủy quyền (có thể để chưa kích hoạt).');
  }

  await assertOperationalRoleInvariants(user, req.body, session);

  const before = accountAccessSnapshot(user);
  const wasNamed = user.isNamedAccount === true;
  const previousName = user.fullName;
  const previousRole = user.role;
  if (req.body.fullName !== undefined) user.fullName = req.body.fullName;
  if (req.body.role !== undefined) user.role = req.body.role;
  if (req.body.department !== undefined) user.department = req.body.department;
  if (req.body.isActive !== undefined) user.isActive = req.body.isActive;
  if (!canAssignIndividual(user.role) && req.body.isNamedAccount === true) {
    throw httpError(400, 'Chỉ xác nhận người dùng đích danh cho nhân viên hoặc quản lý đơn vị.');
  }
  user.isNamedAccount = canAssignIndividual(user.role) && (req.body.isNamedAccount ?? wasNamed);
  const namedHandover = user.isNamedAccount && (!wasNamed || previousName !== user.fullName);
  const privilegedHandover = !canAssignIndividual(user.role) && (previousRole !== user.role || previousName !== user.fullName);
  if (namedHandover || privilegedHandover) {
    if (!req.body.namedAccountPassword || await bcrypt.compare(req.body.namedAccountPassword, user.password)) {
      throw httpError(400, 'Cần đặt mật khẩu tạm mới để bàn giao riêng cho người dùng đích danh.');
    }
    user.password = await bcrypt.hash(req.body.namedAccountPassword, SALT_ROUNDS);
    user.passwordChangedAt = new Date();
    user.mustChangePassword = true;
  } else if (req.body.namedAccountPassword !== undefined) {
    throw httpError(400, 'Chỉ nhập mật khẩu bàn giao khi xác nhận người dùng hoặc bàn giao tài khoản có đặc quyền.');
  }
  if (user.role !== 'DEPUTY_DIRECTOR') {
    user.approvalDelegation = { isActive: false, scopes: [] };
  } else if (req.body.approvalDelegation !== undefined) {
    user.approvalDelegation = normalizeDelegation(req.body.approvalDelegation);
  }
  const changes = describeAccessChange(before, accountAccessSnapshot(user), req.body.accessReason);
  if (changes || namedHandover || privilegedHandover) user.passwordVersion = normalizedPasswordVersion(user) + 1;
  if ((wasNamed || user.isNamedAccount) && (wasNamed !== user.isNamedAccount || previousName !== user.fullName
    || previousRole !== user.role || before.department !== user.department || user.isModified('isActive'))) {
    user.inventoryIdentityVersion = (user.inventoryIdentityVersion ?? 0) + 1;
  }
  await user.save(session ? { session } : {});
  return { id: user._id, username: user.username, changes };
}

router.get('/', authMiddleware, authorizeRoles('ADMIN'), async (req, res, next) => {
  try {
    const users = await publicUserQuery();
    res.json(users);
  } catch (error) {
    next(error);
  }
});

router.post('/', authMiddleware, authorizeRoles('ADMIN'), validateBody(createUserSchema), async (req, res, next) => {
  try {
    if (req.body.isNamedAccount && !canAssignIndividual(req.body.role)) {
      throw httpError(400, 'Chỉ xác nhận người dùng đích danh cho nhân viên hoặc quản lý đơn vị.');
    }
    const username = req.body.username.toLowerCase();
    const passwordHash = await bcrypt.hash(req.body.password, SALT_ROUNDS);
    const mutation = await withAuditedUserMutation(req.user, async ({ session, audit }) => {
      const existing = await User.findOne({ username }).session(session);
      if (existing) throw httpError(409, 'Tên đăng nhập đã tồn tại.');

      const [user] = await User.create([{
        username,
        password: passwordHash,
        fullName: req.body.fullName,
        isNamedAccount: req.body.isNamedAccount === true,
        role: req.body.role,
        department: req.body.department,
        isActive: req.body.isActive ?? true,
        mustChangePassword: true,
        passwordVersion: 0,
        passwordChangedAt: new Date(),
        approvalDelegation: req.body.role === 'DEPUTY_DIRECTOR'
          ? normalizeDelegation(req.body.approvalDelegation)
          : { isActive: false, scopes: [] },
      }], { session });
      await audit({
        action: 'TẠO MỚI',
        entity: 'Tài khoản',
        entityId: user.username,
        user: req.user.username,
        details: describeAccessChange(null, accountAccessSnapshot(user), req.body.accessReason),
      });
      return { id: user._id };
    });

    const created = await User.findById(mutation.id).select('-password');
    res.status(201).json(created);
  } catch (error) {
    next(error);
  }
});

router.put('/:id', authMiddleware, authorizeRoles('ADMIN'), validateBody(updateUserSchema), async (req, res, next) => {
  try {
    const guardOperationalRoles = updateMayAffectOperationalRoles(req.body);
    const mutation = await withAuditedUserMutation(req.user, async ({ session, audit }) => {
      const result = await updateManagedUser(req, session);
      await audit({
        action: 'CẬP NHẬT',
        entity: 'Tài khoản',
        entityId: result.username,
        user: req.user.username,
        details: result.changes || `Cập nhật thông tin tài khoản ${result.username}`,
      });
      return result;
    }, { guardOperationalRoles });

    const updated = await User.findById(mutation.id).select('-password');
    res.json(updated);
  } catch (error) {
    next(error);
  }
});

router.put('/:id/password', authMiddleware, authorizeRoles('ADMIN'), validateBody(resetUserPasswordSchema), async (req, res, next) => {
  try {
    const passwordHash = await bcrypt.hash(req.body.password, SALT_ROUNDS);
    await withAuditedUserMutation(req.user, async ({ session, audit }) => {
      const user = await User.findById(req.params.id)
        .select('username password passwordVersion updatedAt')
        .session(session);
      if (!user) throw httpError(404, 'Không tìm thấy tài khoản.');
      checkUserVersion(user, req.body.expectedUpdatedAt);
      if (await bcrypt.compare(req.body.password, user.password)) {
        throw httpError(400, 'Mật khẩu tạm thời mới phải khác mật khẩu hiện tại.');
      }

      const version = normalizedPasswordVersion(user);
      const result = await User.updateOne(
        {
          _id: user._id,
          password: user.password,
          updatedAt: user.updatedAt ?? null,
          ...passwordVersionFilter(version),
        },
        {
          $set: {
            password: passwordHash,
            mustChangePassword: true,
            passwordChangedAt: new Date(),
          },
          $inc: { passwordVersion: 1 },
        },
        { session },
      );
      if (result.modifiedCount !== 1) {
        throw httpError(409, 'Mật khẩu vừa được đặt lại trong một phiên khác. Hãy tải lại danh sách tài khoản.');
      }
      await audit({
        action: 'CẬP NHẬT',
        entity: 'Tài khoản',
        entityId: user.username,
        user: req.user.username,
        details: `Đặt lại mật khẩu tài khoản ${user.username}`,
      });
    });

    res.json({ message: 'Đã đặt mật khẩu tạm thời, thu hồi phiên cũ và yêu cầu người dùng đổi mật khẩu khi đăng nhập.' });
  } catch (error) {
    next(error);
  }
});

router.delete('/:id', authMiddleware, authorizeRoles('ADMIN'), validateBody(deleteUserSchema), async (req, res, next) => {
  try {
    await withAuditedUserMutation(req.user, async ({ session, audit }) => {
      const user = await User.findById(req.params.id).session(session);
      if (!user) throw httpError(404, 'Không tìm thấy tài khoản.');
      checkUserVersion(user, req.body.expectedUpdatedAt);
      if (isSelf(req, user)) {
        throw httpError(400, 'Không được tự xóa tài khoản đang đăng nhập.');
      }
      await assertOperationalRoleInvariants(user, { isActive: false }, session);

      const result = await User.deleteOne({ _id: user._id }).session(session);
      if (result.deletedCount !== 1) {
        throw httpError(409, 'Tài khoản vừa được thay đổi trong một phiên khác. Hãy tải lại danh sách.');
      }
      await audit({
        action: 'XÓA',
        entity: 'Tài khoản',
        entityId: user.username,
        user: req.user.username,
        details: describeAccessChange(accountAccessSnapshot(user), null, req.body.accessReason),
      });
      return { username: user.username };
    }, { guardOperationalRoles: true });

    res.json({ message: 'Đã xóa tài khoản.' });
  } catch (error) {
    next(error);
  }
});

export default router;
