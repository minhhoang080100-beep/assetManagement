import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { Search, Shield, UserPlus, Users, X } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useOutletContext } from 'react-router-dom';
import toast from 'react-hot-toast';
import api, { ApiError } from '../lib/api';
import { DEPARTMENTS } from '../lib/constants';
import { getRoleName } from '../lib/access';
import { getErrorMessage } from '../lib/errors';
import type { ApprovalDelegation, ApprovalScope, AuthUser, UserAccount, UserRole } from '../lib/types';
import QueryErrorState from '../components/QueryErrorState';

interface OutletCtx {
  user: AuthUser;
}

interface UserFormState {
  username: string;
  fullName: string;
  role: UserRole;
  department: string;
  password: string;
  isActive: boolean;
  accessReason: string;
  isNamedAccount: boolean;
  approvalDelegation?: ApprovalDelegation;
}

const roleOptions: UserRole[] = ['USER', 'HCTH', 'DIRECTOR', 'DEPUTY_DIRECTOR', 'MANAGER', 'ADMIN'];
const approvalScopes: Array<{ value: ApprovalScope; label: string }> = [
  { value: 'PROCUREMENT', label: 'Duyệt nhu cầu và kế hoạch mua sắm' },
  { value: 'REPAIR', label: 'Sửa chữa' },
  { value: 'MAINTENANCE', label: 'Bảo dưỡng' },
  { value: 'DISPOSAL', label: 'Thanh lý tài sản' },
];
const emptyForm: UserFormState = {
  username: '',
  fullName: '',
  role: 'USER',
  department: '',
  password: '',
  isActive: true,
  accessReason: '',
  isNamedAccount: false,
  approvalDelegation: { isActive: false, reference: '', validFrom: '', validUntil: '', scopes: [] },
};

function isStrongPassword(value: string): boolean {
  return value.length >= 12
    && new TextEncoder().encode(value).length <= 72
    && /[A-Za-zÀ-ỹ]/u.test(value)
    && /\d/.test(value)
    && /[^\p{L}\p{N}\s]/u.test(value);
}

function toVietnamDateInput(value?: string): string {
  if (!value) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  const getPart = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value || '';
  return `${getPart('year')}-${getPart('month')}-${getPart('day')}`;
}

function serializeDelegation(delegation?: ApprovalDelegation): ApprovalDelegation | undefined {
  if (!delegation) return undefined;
  return {
    isActive: delegation.isActive,
    reference: delegation.reference?.trim() || undefined,
    scopes: [...delegation.scopes].sort(),
    validFrom: toVietnamDateInput(delegation.validFrom) || undefined,
    validUntil: toVietnamDateInput(delegation.validUntil) || undefined,
  };
}

export default function UserManagementPage() {
  const { user } = useOutletContext<OutletCtx>();
  const queryClient = useQueryClient();
  const [searchTerm, setSearchTerm] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | UserRole>('all');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<UserAccount | null>(null);
  const [resetUser, setResetUser] = useState<UserAccount | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [deletingUser, setDeletingUser] = useState<UserAccount | null>(null);
  const [deletionReason, setDeletionReason] = useState('');
  const [form, setForm] = useState<UserFormState>(emptyForm);

  const departments = useMemo(
    () => DEPARTMENTS.flatMap((group) => group.items.map((item) => `${group.group} - ${item}`)),
    [],
  );

  const userQuery = useQuery({
    queryKey: ['users'],
    queryFn: () => api.get<UserAccount[]>('/api/users'),
    enabled: user.role === 'ADMIN',
  });
  const { data: users = [], isLoading } = userQuery;

  const createMutation = useMutation({
    mutationFn: (payload: UserFormState) => api.post<UserAccount, UserFormState>('/api/users', payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['users'] });
      setIsModalOpen(false);
      toast.success('Đã tạo tài khoản');
    },
    onError: (err: unknown) => toast.error(getErrorMessage(err, 'Lỗi tạo tài khoản')),
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: Partial<Omit<UserFormState, 'username' | 'password'>> & { expectedUpdatedAt?: string; namedAccountPassword?: string } }) =>
      api.put<UserAccount>(`/api/users/${id}`, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['users'] });
      setIsModalOpen(false);
      setEditingUser(null);
      toast.success('Đã cập nhật tài khoản');
    },
    onError: (err: unknown) => toast.error(getErrorMessage(err, 'Lỗi cập nhật tài khoản')),
  });

  const resetMutation = useMutation({
    mutationFn: ({ account, password }: { account: UserAccount; password: string }) =>
      api.put<{ message: string }>(`/api/users/${account._id}/password`, {
        password, expectedUpdatedAt: account.updatedAt ?? null,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['users'] });
      setResetUser(null);
      setResetPassword('');
      toast.success('Đã đặt lại mật khẩu');
    },
    onError: (error: unknown) => {
      if (error instanceof ApiError && error.status === 409) {
        queryClient.invalidateQueries({ queryKey: ['users'] });
        setResetUser(null);
        setResetPassword('');
      }
      toast.error(getErrorMessage(error, 'Lỗi đặt lại mật khẩu'));
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (account: UserAccount) => api.delete<{ message: string }>(`/api/users/${account._id}`, {
      accessReason: deletionReason.trim(), expectedUpdatedAt: account.updatedAt,
    }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['users'] });
      setDeletingUser(null);
      setDeletionReason('');
      toast.success('Đã xóa tài khoản');
    },
    onError: (err: unknown) => toast.error(getErrorMessage(err, 'Lỗi xóa tài khoản')),
  });
  const anyMutationPending = createMutation.isPending
    || updateMutation.isPending
    || resetMutation.isPending
    || deleteMutation.isPending;

  const filteredUsers = users.filter((account) => {
    const q = searchTerm.toLowerCase();
    const matchesSearch =
      account.username.toLowerCase().includes(q) ||
      account.fullName.toLowerCase().includes(q) ||
      account.department.toLowerCase().includes(q);
    const matchesRole = roleFilter === 'all' || account.role === roleFilter;
    return matchesSearch && matchesRole;
  });

  const stats = {
    total: users.length,
    active: users.filter((account) => account.isActive !== false).length,
    admins: users.filter((account) => account.role === 'ADMIN').length,
  };

  const openCreateModal = () => {
    setEditingUser(null);
    setForm({ ...emptyForm, department: departments[0] || '' });
    setIsModalOpen(true);
  };

  const openEditModal = (account: UserAccount, active = account.isActive !== false) => {
    setEditingUser(account);
    setForm({
      username: account.username,
      fullName: account.fullName,
      role: account.role,
      department: account.department,
      password: '',
      isActive: active,
      isNamedAccount: account.isNamedAccount === true,
      accessReason: '',
      approvalDelegation: account.approvalDelegation ? {
        ...account.approvalDelegation,
        validFrom: toVietnamDateInput(account.approvalDelegation.validFrom),
        validUntil: toVietnamDateInput(account.approvalDelegation.validUntil),
      } : { isActive: false, reference: '', validFrom: '', validUntil: '', scopes: [] },
    });
    setIsModalOpen(true);
  };

  const delegationChanged = form.role === 'DEPUTY_DIRECTOR' && (
    editingUser?.role !== form.role ||
    JSON.stringify(serializeDelegation(form.approvalDelegation)) !== JSON.stringify(serializeDelegation(editingUser.approvalDelegation))
  );
  const personalRole = form.role === 'USER' || form.role === 'MANAGER';
  const named = personalRole && form.isNamedAccount;
  const handingOver = !!editingUser && (named
    ? editingUser.isNamedAccount !== true || form.fullName.trim() !== editingUser.fullName
    : !personalRole && (editingUser.role !== form.role || form.fullName.trim() !== editingUser.fullName));
  const accessChanged = !editingUser || form.role !== editingUser.role || named !== (editingUser.isNamedAccount === true) || handingOver
    || form.department.trim() !== editingUser.department || form.isActive !== (editingUser.isActive !== false) || delegationChanged;

  const submitForm = (event: FormEvent) => {
    event.preventDefault();
    if (!form.fullName.trim() || !form.department.trim()) {
      toast.error('Vui lòng nhập đủ họ tên và phòng ban');
      return;
    }
    if (form.role === 'DEPUTY_DIRECTOR' && form.approvalDelegation?.isActive) {
      const delegation = form.approvalDelegation;
      if (!delegation.reference?.trim() || !delegation.validFrom || !delegation.validUntil || delegation.scopes.length === 0) {
        toast.error('Vui lòng nhập văn bản, thời hạn và ít nhất một phạm vi ủy quyền.');
        return;
      }
      if (new Date(delegation.validFrom) > new Date(delegation.validUntil)) {
        toast.error('Ngày bắt đầu ủy quyền không được sau ngày kết thúc.');
        return;
      }
    }

    if (editingUser) {
      if (handingOver && !isStrongPassword(form.password)) {
        toast.error('Mật khẩu bàn giao cần từ 12 ký tự, có chữ, số và ký tự đặc biệt.');
        return;
      }
      const changes = {
        ...(form.fullName.trim() !== editingUser.fullName && { fullName: form.fullName.trim() }),
        ...(form.role !== editingUser.role && { role: form.role }),
        ...(form.department.trim() !== editingUser.department && { department: form.department.trim() }),
        ...(form.isActive !== (editingUser.isActive !== false) && { isActive: form.isActive }),
        ...(named !== (editingUser.isNamedAccount === true) && { isNamedAccount: named }),
        ...(handingOver && { namedAccountPassword: form.password }),
        ...(delegationChanged && { approvalDelegation: serializeDelegation(form.approvalDelegation) }),
      };
      if (!Object.keys(changes).length) { setIsModalOpen(false); return; }
      updateMutation.mutate({
        id: editingUser._id,
        data: {
          ...changes,
          expectedUpdatedAt: editingUser.updatedAt,
          accessReason: accessChanged ? form.accessReason.trim() : undefined,
        },
      });
      return;
    }

    if (!form.username.trim() || !isStrongPassword(form.password)) {
      toast.error('Mật khẩu tạm thời cần ít nhất 12 ký tự, không quá 72 byte UTF-8, gồm chữ, số và ký tự đặc biệt');
      return;
    }
    createMutation.mutate({
      ...form,
      username: form.username.trim().toLowerCase(),
      isNamedAccount: named,
      approvalDelegation: form.role === 'DEPUTY_DIRECTOR' ? serializeDelegation(form.approvalDelegation) : undefined,
    });
  };

  if (user.role !== 'ADMIN') {
    return (
      <div className="rounded-lg border bg-card p-8 text-center text-muted-foreground">
        Bạn không có quyền truy cập màn hình quản lý tài khoản.
      </div>
    );
  }

  if (userQuery.isError) {
    return (
      <QueryErrorState
        message="Không thể tải danh sách tài khoản. Vui lòng thử lại; không thực hiện tạo, khóa hoặc đặt lại mật khẩu khi danh sách chưa đồng bộ."
        onRetry={() => { void userQuery.refetch(); }}
        isRetrying={userQuery.isFetching}
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight flex items-center gap-2">
            <Users className="w-8 h-8 text-blue-600" />
            Quản lý tài khoản
          </h1>
          <p className="text-muted-foreground mt-1">Tạo tài khoản phòng ban, reset mật khẩu và khóa/mở quyền truy cập.</p>
        </div>
        <button onClick={openCreateModal} disabled={anyMutationPending} className="inline-flex min-h-11 items-center justify-center rounded-md text-sm font-medium bg-blue-600 text-white hover:bg-blue-700 px-4 py-2 shadow-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50">
          <UserPlus className="mr-2 h-4 w-4" /> Tạo tài khoản
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="rounded-lg border bg-white p-4">
          <p className="text-sm text-muted-foreground">Tổng tài khoản</p>
          <p className="text-2xl font-bold">{stats.total}</p>
        </div>
        <div className="rounded-lg border bg-white p-4">
          <p className="text-sm text-muted-foreground">Đang hoạt động</p>
          <p className="text-2xl font-bold text-emerald-700">{stats.active}</p>
        </div>
        <div className="rounded-lg border bg-white p-4">
          <p className="text-sm text-muted-foreground">ADMIN</p>
          <p className="text-2xl font-bold text-blue-700">{stats.admins}</p>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative w-full sm:w-[360px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <input
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 pl-9 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            placeholder="Tìm theo tài khoản, họ tên, phòng ban"
          />
        </div>
        <select
          value={roleFilter}
          onChange={(e) => setRoleFilter(e.target.value as 'all' | UserRole)}
          className="flex h-10 w-full sm:w-[220px] rounded-md border border-input bg-background px-3 py-2 text-sm"
        >
          <option value="all">Tất cả vai trò</option>
          {roleOptions.map((role) => <option key={role} value={role}>{getRoleName(role)}</option>)}
        </select>
      </div>

      <div className="bg-card rounded-xl border shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 border-b">
              <tr>
                <th className="p-4 font-semibold text-slate-600">Tài khoản</th>
                <th className="p-4 font-semibold text-slate-600">Phòng ban</th>
                <th className="p-4 font-semibold text-slate-600">Vai trò</th>
                <th className="p-4 font-semibold text-slate-600">Trạng thái</th>
                <th className="p-4 font-semibold text-slate-600 text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {isLoading ? (
                <tr><td colSpan={5} className="p-8 text-center text-muted-foreground">Đang tải dữ liệu...</td></tr>
              ) : filteredUsers.length === 0 ? (
                <tr><td colSpan={5} className="p-8 text-center text-muted-foreground">Không tìm thấy tài khoản.</td></tr>
              ) : filteredUsers.map((account) => (
                <tr key={account._id} className="hover:bg-slate-50/50 transition-colors">
                  <td className="p-4">
                    <p className="font-semibold">{account.username}</p>
                    <p className="text-xs text-muted-foreground">{account.fullName}</p>
                  </td>
                  <td className="p-4 max-w-sm">{account.department}</td>
                  <td className="p-4">
                    <span className="inline-flex items-center rounded-full bg-blue-50 text-blue-700 px-2 py-0.5 text-xs font-semibold">
                      {getRoleName(account.role)}
                    </span>
                  </td>
                  <td className="p-4">
                    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold ${account.isActive === false ? 'bg-red-100 text-red-700' : 'bg-emerald-100 text-emerald-700'}`}>
                      {account.isActive === false ? 'Đã khóa' : 'Hoạt động'}
                    </span>
                  </td>
                  <td className="p-4">
                    <div className="flex justify-end gap-1.5 flex-wrap">
                       <button onClick={() => openEditModal(account)} disabled={anyMutationPending} className="min-h-11 text-xs rounded-md border px-3 py-2 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50">Sửa</button>
                       <button onClick={() => { setResetUser(account); setResetPassword(''); }} disabled={anyMutationPending} className="min-h-11 text-xs rounded-md border px-3 py-2 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50">Reset mật khẩu</button>
                       <button onClick={() => openEditModal(account, account.isActive === false)} disabled={anyMutationPending} className="min-h-11 text-xs rounded-md border px-3 py-2 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50">{account.isActive === false ? 'Mở khóa' : 'Khóa'}</button>
                      <button
                        onClick={() => {
                          setDeletingUser(account); setDeletionReason('');
                        }}
                         disabled={anyMutationPending}
                         className="min-h-11 text-xs rounded-md border border-red-200 text-red-700 px-3 py-2 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        Xóa
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {isModalOpen && (
        <div role="dialog" aria-modal="true" aria-labelledby="user-form-title" className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-card w-full max-w-2xl rounded-xl border shadow-lg overflow-hidden">
            <div className="p-6 border-b flex justify-between items-center">
              <h2 id="user-form-title" className="text-xl font-bold flex items-center gap-2">
                <Shield className="w-5 h-5 text-blue-600" /> {editingUser ? 'Cập nhật tài khoản' : 'Tạo tài khoản'}
              </h2>
              <button type="button" onClick={() => setIsModalOpen(false)} disabled={anyMutationPending} aria-label="Đóng biểu mẫu tài khoản" className="inline-flex min-h-11 min-w-11 items-center justify-center p-2 hover:bg-slate-100 rounded disabled:cursor-not-allowed disabled:opacity-50"><X className="w-5 h-5" aria-hidden="true" /></button>
            </div>
            <form onSubmit={submitForm}>
              <div className="p-6 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-sm font-medium">Tên đăng nhập</label>
                    <input value={form.username} disabled={Boolean(editingUser)} onChange={(e) => setForm({ ...form, username: e.target.value })} className="w-full h-10 rounded-md border px-3 py-2 text-sm disabled:bg-slate-100" />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-sm font-medium">Họ tên / Tên phòng ban</label>
                    <input value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} className="w-full h-10 rounded-md border px-3 py-2 text-sm" />
                  </div>
                </div>
                {!editingUser && (
                  <div className="space-y-1.5">
                    <label className="text-sm font-medium">Mật khẩu khởi tạo</label>
                    <input type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} className="w-full h-10 rounded-md border px-3 py-2 text-sm" /><p className="text-xs text-muted-foreground">Ít nhất 12 ký tự và không quá 72 byte UTF-8, gồm chữ, số và ký tự đặc biệt; gửi qua kênh an toàn. Người dùng bắt buộc đổi sau lần đăng nhập đầu tiên.</p>
                  </div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-sm font-medium">Vai trò</label>
                    <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as UserRole })} className="w-full h-10 rounded-md border px-3 py-2 text-sm">
                      {roleOptions.map((role) => <option key={role} value={role}>{getRoleName(role)}</option>)}
                    </select>
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-sm font-medium">Trạng thái</label>
                    <select value={form.isActive ? 'active' : 'locked'} onChange={(e) => setForm({ ...form, isActive: e.target.value === 'active' })} className="w-full h-10 rounded-md border px-3 py-2 text-sm">
                      <option value="active">Hoạt động</option>
                      <option value="locked">Đã khóa</option>
                    </select>
                  </div>
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="account-department" className="text-sm font-medium">Phòng ban</label>
                  <input id="account-department" list="account-departments" required maxLength={300} value={form.department}
                    onChange={(e) => setForm({ ...form, department: e.target.value })} className="w-full h-11 rounded-md border px-3 py-2 text-sm" />
                  <datalist id="account-departments">
                    {[...new Set([...departments, ...(userQuery.data || []).map(account => account.department)])].map(department => <option key={department} value={department} />)}
                  </datalist>
                  <p className="text-xs text-muted-foreground">Chọn phòng hiện có hoặc nhập tên đơn vị mới theo quyết định tổ chức, gồm cả tên cơ sở.</p>
                </div>
                {personalRole && <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={named} onChange={e => setForm({ ...form, isNamedAccount: e.target.checked })} />
                  Xác nhận tài khoản do riêng người có họ tên trên sử dụng
                </label>}
                {handingOver && <div className="space-y-1">
                  <label htmlFor="personal-password" className="text-sm font-medium">Mật khẩu tạm mới để bàn giao riêng *</label>
                  <input id="personal-password" type="password" autoComplete="new-password" required value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} className="w-full rounded-md border px-3 py-2 text-sm" />
                  <p className="text-xs text-slate-600">Hệ thống thu hồi phiên cũ và yêu cầu người nhận đổi mật khẩu lần đầu.</p>
                </div>}
                {form.role === 'DEPUTY_DIRECTOR' && (
                  <fieldset className="rounded-lg border border-amber-200 bg-amber-50/50 p-4 space-y-3">
                    <legend className="px-1 text-sm font-semibold text-amber-900">Ủy quyền phê duyệt</legend>
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={Boolean(form.approvalDelegation?.isActive)}
                        onChange={(e) => setForm({ ...form, approvalDelegation: { ...(form.approvalDelegation || { scopes: [] }), isActive: e.target.checked } })}
                      />
                      Kích hoạt ủy quyền
                    </label>
                    <div className="space-y-1"><label htmlFor="delegation-reference" className="text-xs font-medium">Số/văn bản ủy quyền *</label><input id="delegation-reference" value={form.approvalDelegation?.reference || ''} onChange={(e) => setForm({ ...form, approvalDelegation: { ...(form.approvalDelegation || { isActive: false, scopes: [] }), reference: e.target.value } })} className="w-full h-10 rounded-md border px-3 py-2 text-sm" placeholder="VD: 15/UQ-CNT ngày 01/04/2026" /></div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1"><label htmlFor="delegation-from" className="text-xs font-medium">Hiệu lực từ *</label><input id="delegation-from" type="date" value={toVietnamDateInput(form.approvalDelegation?.validFrom)} onChange={(e) => setForm({ ...form, approvalDelegation: { ...(form.approvalDelegation || { isActive: false, scopes: [] }), validFrom: e.target.value } })} className="w-full h-10 rounded-md border px-3 py-2 text-sm" /></div>
                      <div className="space-y-1"><label htmlFor="delegation-until" className="text-xs font-medium">Hiệu lực đến *</label><input id="delegation-until" type="date" value={toVietnamDateInput(form.approvalDelegation?.validUntil)} onChange={(e) => setForm({ ...form, approvalDelegation: { ...(form.approvalDelegation || { isActive: false, scopes: [] }), validUntil: e.target.value } })} className="w-full h-10 rounded-md border px-3 py-2 text-sm" /></div>
                    </div>
                    <div>
                      <p className="text-xs font-medium mb-2">Phạm vi ủy quyền *</p>
                      <div className="flex flex-wrap gap-3">
                        {approvalScopes.map((scope) => (
                          <label key={scope.value} className="flex items-center gap-2 text-sm">
                            <input
                              type="checkbox"
                              checked={form.approvalDelegation?.scopes.includes(scope.value) || false}
                              onChange={(e) => {
                                const current = form.approvalDelegation || { isActive: false, scopes: [] };
                                const scopes = e.target.checked ? [...current.scopes, scope.value] : current.scopes.filter((item) => item !== scope.value);
                                setForm({ ...form, approvalDelegation: { ...current, scopes } });
                              }}
                            />
                            {scope.label}
                          </label>
                        ))}
                      </div>
                    </div>
                    <p className="text-xs text-amber-800">Phó Tổng giám đốc phê duyệt trong phạm vi và thời hạn ủy quyền. Riêng hợp đồng mua sắm từ 20 triệu đồng phải do Tổng giám đốc duyệt.</p>
                  </fieldset>
                )}
                {accessChanged && <div className="space-y-1">
                  <label htmlFor="access-reason" className="text-sm font-medium">Căn cứ phân quyền *</label>
                  <textarea id="access-reason" required maxLength={500} value={form.accessReason} onChange={e => setForm({ ...form, accessReason: e.target.value })} placeholder="Số quyết định, văn bản phân công hoặc lý do thay đổi" className="w-full rounded-md border px-3 py-2 text-sm" />
                </div>}
              </div>
              <div className="p-6 border-t bg-slate-50 flex justify-end gap-2">
                <button type="button" onClick={() => setIsModalOpen(false)} disabled={anyMutationPending} className="min-h-11 px-4 py-2 text-sm border rounded-md disabled:cursor-not-allowed disabled:opacity-50">Hủy</button>
                <button type="submit" disabled={anyMutationPending} className="min-h-11 px-4 py-2 text-sm bg-blue-600 text-white rounded-md disabled:opacity-50">
                  {editingUser ? 'Lưu thay đổi' : 'Tạo tài khoản'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {deletingUser && (
        <div role="dialog" aria-modal="true" aria-labelledby="delete-account-title" className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4">
          <form className="w-full max-w-md space-y-4 rounded-xl border bg-card p-6 shadow-lg" onSubmit={e => { e.preventDefault(); if (deletionReason.trim()) deleteMutation.mutate(deletingUser); }}>
            <h2 id="delete-account-title" className="text-lg font-semibold">Xóa tài khoản {deletingUser.username}?</h2>
            <label className="block text-sm font-medium" htmlFor="delete-reason">Căn cứ thu hồi quyền *</label>
            <textarea id="delete-reason" required maxLength={500} value={deletionReason} onChange={e => setDeletionReason(e.target.value)} className="w-full rounded-md border px-3 py-2 text-sm" />
            <div className="flex justify-end gap-2">
              <button type="button" disabled={anyMutationPending} onClick={() => setDeletingUser(null)} className="min-h-11 rounded-md border px-4">Hủy</button>
              <button type="submit" disabled={!deletionReason.trim() || anyMutationPending} className="min-h-11 rounded-md bg-red-700 px-4 text-white disabled:opacity-50">Xóa tài khoản</button>
            </div>
          </form>
        </div>
      )}
      {resetUser && (
        <div role="dialog" aria-modal="true" aria-labelledby="reset-password-title" className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-card w-full max-w-md rounded-xl border shadow-lg overflow-hidden">
            <div className="p-6 border-b flex justify-between items-center">
              <h2 id="reset-password-title" className="text-lg font-bold">Reset mật khẩu</h2>
              <button type="button" onClick={() => setResetUser(null)} disabled={anyMutationPending} aria-label="Đóng biểu mẫu đặt lại mật khẩu" className="inline-flex min-h-11 min-w-11 items-center justify-center p-2 hover:bg-slate-100 rounded disabled:cursor-not-allowed disabled:opacity-50"><X className="w-5 h-5" aria-hidden="true" /></button>
            </div>
            <div className="p-6 space-y-3">
              <p className="text-sm text-muted-foreground">Tài khoản: <span className="font-medium text-foreground">{resetUser.username}</span></p>
              <p className="text-sm">{resetUser.fullName} · {resetUser.department}</p>
              <label htmlFor="reset-password" className="block text-sm font-medium">Mật khẩu tạm thời</label><input id="reset-password" type="password" autoComplete="new-password" value={resetPassword} onChange={(e) => setResetPassword(e.target.value)} className="w-full h-10 rounded-md border px-3 py-2 text-sm" /><p className="text-xs text-muted-foreground">Ít nhất 12 ký tự và không quá 72 byte UTF-8, gồm chữ, số và ký tự đặc biệt; không dùng mật khẩu mặc định chung.</p>
            </div>
            <div className="p-6 border-t bg-slate-50 flex justify-end gap-2">
              <button onClick={() => setResetUser(null)} disabled={anyMutationPending} className="min-h-11 px-4 py-2 text-sm border rounded-md disabled:cursor-not-allowed disabled:opacity-50">Hủy</button>
              <button onClick={() => isStrongPassword(resetPassword) ? resetMutation.mutate({ account: resetUser, password: resetPassword }) : toast.error('Mật khẩu tạm thời cần ít nhất 12 ký tự, không quá 72 byte UTF-8, gồm chữ, số và ký tự đặc biệt.')} disabled={anyMutationPending} className="min-h-11 px-4 py-2 text-sm bg-blue-600 text-white rounded-md disabled:opacity-50">Đặt lại</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
