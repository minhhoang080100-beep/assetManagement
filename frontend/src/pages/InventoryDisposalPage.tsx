import { useState } from 'react';
import { ClipboardCheck, Trash2, CheckCircle2, Pencil, X, XCircle } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useOutletContext } from 'react-router-dom';
import toast from 'react-hot-toast';
import api from '../lib/api';
import { canApproveScope, isHcthRole } from '../lib/access';
import type { AuthUser, DisposalRequest, Equipment, InventoryAudit, InventoryItem } from '../lib/types';
import { getErrorMessage } from '../lib/errors';
import QueryErrorState from '../components/QueryErrorState';

interface OutletCtx {
  user: AuthUser;
}

interface CreateInventoryPayload {
  title: string;
  period: string;
  department?: string;
  items: InventoryItem[];
}

interface CreateDisposalPayload {
  equipmentId: string;
  reason: string;
  note?: string;
}

interface InventoryResultEditor {
  auditId: string;
  expectedRevision: number;
  item: InventoryItem;
}

export default function InventoryDisposalPage() {
  const { user } = useOutletContext<OutletCtx>();
  const canApprove = canApproveScope(user, 'DISPOSAL');
  const isHcth = isHcthRole(user.role);
  const queryClient = useQueryClient();
  const [auditTitle, setAuditTitle] = useState(`Kiểm kê tài sản ${new Date().getFullYear()}`);
  const [auditPeriod, setAuditPeriod] = useState(`${new Date().getFullYear()}`);
  const [selectedCode, setSelectedCode] = useState('');
  const [disposalReason, setDisposalReason] = useState('');
  const [resultEditor, setResultEditor] = useState<InventoryResultEditor | null>(null);
  const [rejectingDisposal, setRejectingDisposal] = useState<DisposalRequest | null>(null);
  const [disposalRejectionReason, setDisposalRejectionReason] = useState('');

  const equipmentQuery = useQuery({
    queryKey: ['equipments'],
    queryFn: () => api.get<Equipment[]>('/api/equipments')
  });
  const { data: equipments = [] } = equipmentQuery;

  const auditQuery = useQuery({
    queryKey: ['inventory-audits'],
    queryFn: () => api.get<InventoryAudit[]>('/api/inventory/audits')
  });
  const { data: audits = [], isLoading: loadingAudits } = auditQuery;

  const disposalQuery = useQuery({
    queryKey: ['disposals'],
    queryFn: () => api.get<DisposalRequest[]>('/api/inventory/disposals')
  });
  const { data: disposals = [], isLoading: loadingDisposals } = disposalQuery;

  const createAuditMutation = useMutation({
    mutationFn: (payload: CreateInventoryPayload) => api.post<InventoryAudit, CreateInventoryPayload>('/api/inventory/audits', payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['inventory-audits'] });
      toast.success('Đã lập biên bản kiểm kê');
    },
    onError: (err: unknown) => toast.error(getErrorMessage(err, 'Lỗi lập kiểm kê'))
  });

  const completeAuditMutation = useMutation({
    mutationFn: (audit: InventoryAudit) => api.put<InventoryAudit, { status: 'Hoàn tất'; expectedRevision: number }>(
      `/api/inventory/audits/${audit._id}`,
      { status: 'Hoàn tất', expectedRevision: audit.revision ?? 0 },
    ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['inventory-audits'] });
      queryClient.invalidateQueries({ queryKey: ['equipments'] });
      toast.success('Đã hoàn tất kiểm kê và cập nhật tài sản');
    },
    onError: (err: unknown) => toast.error(getErrorMessage(err, 'Lỗi hoàn tất kiểm kê'))
  });

  const updateAuditItemMutation = useMutation({
    mutationFn: (editor: InventoryResultEditor) => api.patch<InventoryAudit, {
      expectedRevision: number;
      actualStatus: InventoryItem['actualStatus'];
      condition: number;
      note?: string;
      recommendation: InventoryItem['recommendation'];
    }>(
      `/api/inventory/audits/${editor.auditId}/items/${encodeURIComponent(editor.item.equipmentCode)}`,
      {
        expectedRevision: editor.expectedRevision,
        actualStatus: editor.item.actualStatus,
        condition: editor.item.condition ?? 100,
        note: editor.item.note,
        recommendation: editor.item.recommendation,
      },
    ),
    onSuccess: (updatedAudit) => {
      queryClient.setQueryData<InventoryAudit[]>(['inventory-audits'], (current = []) => (
        current.map((audit) => audit._id === updatedAudit._id ? updatedAudit : audit)
      ));
      setResultEditor(null);
      toast.success('Đã lưu kết quả kiểm kê');
    },
    onError: (err: unknown) => {
      queryClient.invalidateQueries({ queryKey: ['inventory-audits'] });
      toast.error(getErrorMessage(err, 'Lỗi cập nhật kết quả kiểm kê'));
    },
  });

  const createDisposalMutation = useMutation({
    mutationFn: (payload: CreateDisposalPayload) => api.post<DisposalRequest, CreateDisposalPayload>('/api/inventory/disposals', payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['disposals'] });
      setDisposalReason('');
      toast.success('Đã lập hồ sơ thanh lý');
    },
    onError: (err: unknown) => toast.error(getErrorMessage(err, 'Lỗi lập hồ sơ thanh lý'))
  });

  const updateDisposalMutation = useMutation({
    mutationFn: ({ id, status, rejectionReason }: { id: string; status: DisposalRequest['status']; rejectionReason?: string }) =>
      api.put<DisposalRequest, { status: DisposalRequest['status']; rejectionReason?: string }>(`/api/inventory/disposals/${id}`, { status, rejectionReason }),
    onSuccess: (_result, variables) => {
      queryClient.invalidateQueries({ queryKey: ['disposals'] });
      queryClient.invalidateQueries({ queryKey: ['equipments'] });
      if (variables.status === 'Từ chối') {
        setRejectingDisposal(null);
        setDisposalRejectionReason('');
      }
      toast.success('Đã cập nhật hồ sơ thanh lý');
    },
    onError: (err: unknown) => toast.error(getErrorMessage(err, 'Lỗi cập nhật thanh lý'))
  });

  const selectedEquipment = equipments.find((eq) => eq.code === selectedCode);
  const activeEquipments = equipments.filter(
    (eq): eq is Equipment & { status: InventoryItem['actualStatus'] } => eq.status !== 'Thanh lý',
  );

  const createAudit = () => {
    if (activeEquipments.length === 0) return toast.error('Chưa có tài sản đang hoạt động để kiểm kê.');
    createAuditMutation.mutate({
      title: auditTitle,
      period: auditPeriod,
      department: user.department,
      items: activeEquipments.map((eq) => ({
        equipmentCode: eq.code,
        equipmentName: eq.name,
        department: eq.department,
        actualStatus: eq.status,
        condition: eq.condition ?? 100,
        note: '',
        recommendation: eq.status === 'Kém phẩm chất' ? 'Thanh lý' : 'Không',
      })),
    });
  };

  const createDisposal = () => {
    if (!selectedEquipment) return toast.error('Chọn thiết bị cần thanh lý.');
    const equipmentId = selectedEquipment._id;
    if (!equipmentId) return toast.error('Tài sản chưa có định danh hợp lệ; vui lòng tải lại danh mục.');
    if (!disposalReason.trim()) return toast.error('Nhập lý do thanh lý.');
    createDisposalMutation.mutate({
      equipmentId,
      reason: disposalReason,
    });
  };

  const openResultEditor = (audit: InventoryAudit, item: InventoryItem) => {
    setResultEditor({
      auditId: audit._id,
      expectedRevision: audit.revision ?? 0,
      item: { ...item },
    });
  };

  const formatDate = (date?: string) => date ? new Date(date).toLocaleDateString('vi-VN') : '';

  if (equipmentQuery.isError || auditQuery.isError || disposalQuery.isError) {
    return (
      <QueryErrorState
        message="Không thể tải đủ danh mục tài sản, biên bản kiểm kê và hồ sơ thanh lý. Vui lòng thử lại trước khi thao tác."
        onRetry={() => { void Promise.all([equipmentQuery.refetch(), auditQuery.refetch(), disposalQuery.refetch()]); }}
        isRetrying={equipmentQuery.isFetching || auditQuery.isFetching || disposalQuery.isFetching}
      />
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight flex items-center gap-2">
          <ClipboardCheck className="w-8 h-8 text-emerald-600" /> Kiểm kê & Thanh lý
        </h1>
        <p className="text-muted-foreground mt-1">Quản lý biên bản kiểm kê tài sản và hồ sơ thanh lý theo SOP.</p>
      </div>

      {user.role === 'DEPUTY_DIRECTOR' && !canApprove && (
        <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          Chưa có ủy quyền thanh lý tài sản còn hiệu lực; các nút phê duyệt được ẩn.
        </div>
      )}

      {isHcth && (
        <div className="grid md:grid-cols-2 gap-4">
          <div className="rounded-xl border bg-card p-5 space-y-3">
            <h2 className="font-semibold">Lập biên bản kiểm kê</h2>
            <label htmlFor="audit-title" className="block text-sm">Tên biên bản<input id="audit-title" value={auditTitle} onChange={e => setAuditTitle(e.target.value)} className="w-full border rounded px-3 py-2 text-sm mt-1" /></label>
            <label htmlFor="audit-period" className="block text-sm">Kỳ kiểm kê<input id="audit-period" value={auditPeriod} onChange={e => setAuditPeriod(e.target.value)} className="w-full border rounded px-3 py-2 text-sm mt-1" /></label>
            <button onClick={createAudit} disabled={createAuditMutation.isPending} className="bg-emerald-600 text-white rounded-md px-4 py-2 text-sm hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50">
              {createAuditMutation.isPending ? 'Đang tạo...' : 'Tạo từ danh mục hiện tại'}
            </button>
          </div>

          <div className="rounded-xl border bg-card p-5 space-y-3">
            <h2 className="font-semibold">Lập hồ sơ thanh lý</h2>
            <select value={selectedCode} onChange={e => setSelectedCode(e.target.value)} className="w-full border rounded px-3 py-2 text-sm">
              <option value="">Chọn thiết bị</option>
              {activeEquipments.map((eq) => <option key={eq.code} value={eq.code}>{eq.code} - {eq.name}</option>)}
            </select>
            <textarea value={disposalReason} onChange={e => setDisposalReason(e.target.value)} className="w-full border rounded px-3 py-2 text-sm min-h-20" placeholder="Lý do thanh lý"></textarea>
            <button onClick={createDisposal} disabled={createDisposalMutation.isPending} className="bg-red-600 text-white rounded-md px-4 py-2 text-sm hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50">
              {createDisposalMutation.isPending ? 'Đang lập...' : 'Lập hồ sơ'}
            </button>
          </div>
        </div>
      )}

      <div className="grid lg:grid-cols-2 gap-6">
        <div className="rounded-xl border bg-card overflow-hidden">
          <div className="p-4 border-b font-semibold">Biên bản kiểm kê</div>
          {loadingAudits ? <p className="p-4 text-muted-foreground">Đang tải...</p> : audits.map((audit) => (
            <div key={audit._id} className="p-4 border-b last:border-0 space-y-2">
              <div className="flex justify-between gap-3">
                <div>
                  <p className="font-medium">{audit.title}</p>
                  <p className="text-xs text-muted-foreground">{audit.period} • {audit.items.length} thiết bị • {formatDate(audit.createdAt)}</p>
                </div>
                <span className="text-xs rounded-full bg-slate-100 px-2 py-1 h-fit">{audit.status}</span>
              </div>
              <details className="rounded-lg border bg-slate-50/50">
                <summary className="cursor-pointer px-3 py-2 text-sm font-medium">Kết quả từng tài sản</summary>
                <div className="border-t divide-y">
                  {audit.items.map((item) => (
                    <div key={item.equipmentCode} className="p-3 space-y-1.5">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <p className="text-sm font-medium">{item.equipmentCode} - {item.equipmentName}</p>
                          <p className="text-xs text-muted-foreground">{item.department}</p>
                        </div>
                        {isHcth && audit.status === 'Đang kiểm kê' && (
                          <button
                            type="button"
                            onClick={() => openResultEditor(audit, item)}
                            disabled={updateAuditItemMutation.isPending || completeAuditMutation.isPending}
                            className="inline-flex shrink-0 items-center gap-1 rounded border bg-white px-2 py-1 text-xs text-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <Pencil className="h-3 w-3" /> Cập nhật
                          </button>
                        )}
                      </div>
                      <p className="text-xs">Tình trạng: <span className="font-medium">{item.actualStatus}</span> • Chất lượng: {item.condition ?? 100}% • Đề xuất: {item.recommendation}</p>
                      {item.note && <p className="text-xs text-muted-foreground">Ghi chú: {item.note}</p>}
                    </div>
                  ))}
                </div>
              </details>
              {isHcth && audit.status === 'Đang kiểm kê' && (
                <button
                  onClick={() => completeAuditMutation.mutate(audit)}
                  disabled={completeAuditMutation.isPending || updateAuditItemMutation.isPending}
                  className="text-xs bg-emerald-100 text-emerald-700 rounded px-2 py-1 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {completeAuditMutation.isPending && completeAuditMutation.variables?._id === audit._id ? 'Đang hoàn tất...' : 'Hoàn tất kiểm kê'}
                </button>
              )}
            </div>
          ))}
          {!loadingAudits && audits.length === 0 && <p className="p-4 text-muted-foreground">Chưa có biên bản kiểm kê.</p>}
        </div>

        <div className="rounded-xl border bg-card overflow-hidden">
          <div className="p-4 border-b font-semibold">Hồ sơ thanh lý</div>
          {loadingDisposals ? <p className="p-4 text-muted-foreground">Đang tải...</p> : disposals.map((item) => (
            <div key={item._id} className="p-4 border-b last:border-0 space-y-2">
              <div className="flex justify-between gap-3">
                <div>
                  <p className="font-medium">{item.equipmentName}</p>
                  <p className="text-xs text-muted-foreground">{item.equipmentCode} • {item.department}</p>
                  <p className="text-sm mt-1">{item.reason}</p>
                  {item.status === 'Từ chối' && item.rejectionReason && (
                    <div role="alert" className="mt-2 rounded-md border border-red-200 bg-red-50 p-2 text-xs text-red-800">
                      <p className="font-semibold">Lý do từ chối</p>
                      <p className="mt-0.5 whitespace-pre-wrap">{item.rejectionReason}</p>
                      {(item.rejectedBy || item.rejectedDate) && <p className="mt-1 opacity-75">{item.rejectedBy ? `Người từ chối: ${item.rejectedBy}` : ''}{item.rejectedDate ? ` • ${formatDate(item.rejectedDate)}` : ''}</p>}
                    </div>
                  )}
                </div>
                <span className="text-xs rounded-full bg-slate-100 px-2 py-1 h-fit">{item.status}</span>
              </div>
              <div className="flex gap-2">
                {canApprove && item.status === 'Chờ duyệt' && (
                  <>
                    <button disabled={updateDisposalMutation.isPending} onClick={() => updateDisposalMutation.mutate({ id: item._id, status: 'TGĐ phê duyệt' })} className="inline-flex items-center gap-1 text-xs bg-blue-100 text-blue-700 rounded px-2 py-1 disabled:cursor-not-allowed disabled:opacity-50"><CheckCircle2 className="w-3 h-3" /> Duyệt</button>
                    <button disabled={updateDisposalMutation.isPending} onClick={() => { setRejectingDisposal(item); setDisposalRejectionReason(''); }} className="inline-flex items-center gap-1 text-xs bg-red-100 text-red-700 rounded px-2 py-1 disabled:cursor-not-allowed disabled:opacity-50"><XCircle className="w-3 h-3" /> Từ chối</button>
                  </>
                )}
                {isHcth && item.status === 'TGĐ phê duyệt' && (
                  <button disabled={updateDisposalMutation.isPending} onClick={() => updateDisposalMutation.mutate({ id: item._id, status: 'Đã thanh lý' })} className="inline-flex items-center gap-1 text-xs bg-red-600 text-white rounded px-2 py-1 disabled:cursor-not-allowed disabled:opacity-50"><Trash2 className="w-3 h-3" /> Xác nhận thanh lý</button>
                )}
              </div>
            </div>
          ))}
          {!loadingDisposals && disposals.length === 0 && <p className="p-4 text-muted-foreground">Chưa có hồ sơ thanh lý.</p>}
        </div>
      </div>

      {rejectingDisposal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" role="dialog" aria-modal="true" aria-labelledby="disposal-rejection-title">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const reason = disposalRejectionReason.trim();
              if (!reason) {
                toast.error('Nhập lý do từ chối.');
                return;
              }
              updateDisposalMutation.mutate({ id: rejectingDisposal._id, status: 'Từ chối', rejectionReason: reason });
            }}
            className="w-full max-w-lg overflow-hidden rounded-xl border bg-white shadow-xl"
          >
            <div className="flex items-start justify-between border-b p-5">
              <div>
                <h2 id="disposal-rejection-title" className="text-lg font-semibold">Từ chối hồ sơ thanh lý</h2>
                <p className="mt-1 text-sm text-muted-foreground">{rejectingDisposal.equipmentCode} — {rejectingDisposal.equipmentName}</p>
              </div>
              <button type="button" onClick={() => setRejectingDisposal(null)} disabled={updateDisposalMutation.isPending} className="rounded p-1 hover:bg-slate-100 disabled:opacity-50" aria-label="Đóng">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="p-5">
              <label htmlFor="disposal-rejection-reason" className="block text-sm font-medium">Lý do/yêu cầu điều chỉnh *</label>
              <textarea
                id="disposal-rejection-reason"
                value={disposalRejectionReason}
                onChange={(event) => setDisposalRejectionReason(event.target.value)}
                maxLength={3000}
                required
                autoFocus
                className="mt-2 min-h-28 w-full rounded-md border px-3 py-2 text-sm"
                placeholder="Nêu rõ lý do không phê duyệt hồ sơ"
              />
              <p className="mt-1 text-right text-xs text-muted-foreground">{disposalRejectionReason.length}/3000</p>
            </div>
            <div className="flex justify-end gap-2 border-t bg-slate-50 p-5">
              <button type="button" onClick={() => setRejectingDisposal(null)} disabled={updateDisposalMutation.isPending} className="rounded-md border px-4 py-2 text-sm disabled:opacity-50">Hủy</button>
              <button type="submit" disabled={updateDisposalMutation.isPending || !disposalRejectionReason.trim()} className="rounded-md bg-red-600 px-4 py-2 text-sm text-white disabled:cursor-not-allowed disabled:opacity-50">
                {updateDisposalMutation.isPending ? 'Đang xử lý...' : 'Xác nhận từ chối'}
              </button>
            </div>
          </form>
        </div>
      )}

      {resultEditor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" role="dialog" aria-modal="true" aria-labelledby="inventory-result-title">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              updateAuditItemMutation.mutate(resultEditor);
            }}
            className="w-full max-w-lg overflow-hidden rounded-xl border bg-white shadow-xl"
          >
            <div className="flex items-start justify-between border-b p-5">
              <div>
                <h2 id="inventory-result-title" className="text-lg font-semibold">Cập nhật kết quả kiểm kê</h2>
                <p className="mt-1 text-sm text-muted-foreground">{resultEditor.item.equipmentCode} - {resultEditor.item.equipmentName}</p>
              </div>
              <button type="button" onClick={() => setResultEditor(null)} disabled={updateAuditItemMutation.isPending} className="rounded p-1 hover:bg-slate-100 disabled:opacity-50" aria-label="Đóng">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="space-y-4 p-5">
              <label className="block space-y-1.5 text-sm font-medium">
                <span>Tình trạng thực tế</span>
                <select
                  value={resultEditor.item.actualStatus}
                  onChange={(event) => setResultEditor({
                    ...resultEditor,
                    item: { ...resultEditor.item, actualStatus: event.target.value as InventoryItem['actualStatus'] },
                  })}
                  className="h-10 w-full rounded-md border px-3 text-sm"
                >
                  <option value="Tốt">Tốt</option>
                  <option value="Kém phẩm chất">Kém phẩm chất</option>
                  <option value="Đang sửa chữa">Đang sửa chữa</option>
                </select>
              </label>
              <label className="block space-y-1.5 text-sm font-medium">
                <span>Chất lượng còn lại (%)</span>
                <input
                  type="number"
                  min={0}
                  max={100}
                  required
                  value={resultEditor.item.condition ?? 100}
                  onChange={(event) => setResultEditor({
                    ...resultEditor,
                    item: { ...resultEditor.item, condition: Number(event.target.value) },
                  })}
                  className="h-10 w-full rounded-md border px-3 text-sm"
                />
              </label>
              <label className="block space-y-1.5 text-sm font-medium">
                <span>Đề xuất xử lý</span>
                <select
                  value={resultEditor.item.recommendation}
                  onChange={(event) => setResultEditor({
                    ...resultEditor,
                    item: { ...resultEditor.item, recommendation: event.target.value as InventoryItem['recommendation'] },
                  })}
                  className="h-10 w-full rounded-md border px-3 text-sm"
                >
                  <option value="Không">Không</option>
                  <option value="Sửa chữa">Sửa chữa</option>
                  <option value="Thanh lý">Thanh lý</option>
                </select>
              </label>
              <label className="block space-y-1.5 text-sm font-medium">
                <span>Ghi chú kiểm kê</span>
                <textarea
                  value={resultEditor.item.note || ''}
                  onChange={(event) => setResultEditor({
                    ...resultEditor,
                    item: { ...resultEditor.item, note: event.target.value },
                  })}
                  maxLength={3000}
                  className="min-h-24 w-full rounded-md border px-3 py-2 text-sm"
                  placeholder="Mô tả tình trạng thực tế, nguyên nhân hoặc kiến nghị"
                />
              </label>
              <p className="text-xs text-muted-foreground">Đề xuất thanh lý không tự chuyển trạng thái tài sản; vẫn phải lập và phê duyệt hồ sơ thanh lý riêng.</p>
            </div>
            <div className="flex justify-end gap-2 border-t bg-slate-50 p-5">
              <button type="button" onClick={() => setResultEditor(null)} disabled={updateAuditItemMutation.isPending} className="rounded-md border px-4 py-2 text-sm disabled:opacity-50">Hủy</button>
              <button type="submit" disabled={updateAuditItemMutation.isPending} className="rounded-md bg-emerald-600 px-4 py-2 text-sm text-white disabled:cursor-not-allowed disabled:opacity-50">
                {updateAuditItemMutation.isPending ? 'Đang lưu...' : 'Lưu kết quả'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
