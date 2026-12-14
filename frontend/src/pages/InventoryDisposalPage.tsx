import { useState } from 'react';
import { ClipboardCheck, X, XCircle } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useOutletContext, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import api, { ApiError } from '../lib/api';
import { canApproveScope, isHcthRole } from '../lib/access';
import type { AuthUser, DisposalRequest, Equipment, InventoryAudit } from '../lib/types';
import InventoryAuditCard from '../components/InventoryAuditCard';
import InventoryPeriodExport from '../components/InventoryPeriodExport';
import InventoryCampaignPanel from '../components/InventoryCampaignPanel';
import InventoryConditionDrafts from '../components/InventoryConditionDrafts';
import AssetSiteSelector from '../components/AssetSiteSelector';
import { getDepartmentSite, readAssetSite, siteNames, type AssetSite } from '../lib/assetSites';
import { DisposalEvidence, DisposalFieldPanel } from '../components/DisposalFieldPanel';
import { inventoryPeriodKey, reportDepartments } from '../lib/inventoryExport';
import InventoryDepartmentPreview from '../components/InventoryDepartmentPreview';
import InventoryCustodyPanel from '../components/InventoryCustodyPanel';
import { getErrorMessage } from '../lib/errors';
import QueryErrorState from '../components/QueryErrorState';

interface OutletCtx {
  user: AuthUser;
}

interface CreateInventoryPayload {
  title: string;
  period: string;
  department: string;
  recountOf?: string;
  reviewedPreviousReports?: boolean;
}

type CreateInventoryResult = InventoryAudit & { creationOutcome: 'created' | 'existing' };

interface CreateDisposalPayload {
  equipmentId: string;
  reason: string;
  inspectionFinding: string;
  note?: string;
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
  const [inspectionFinding, setInspectionFinding] = useState('');
  const [chosenDepartment, setAuditDepartment] = useState('');
  const [searchParams, setSearchParams] = useSearchParams();
  const site = readAssetSite(searchParams.get('site'));
  const openedAuditId = searchParams.get('report');
  const auditDepartment = !site || getDepartmentSite(chosenDepartment) === site ? chosenDepartment : '';
  const [rejectingDisposal, setRejectingDisposal] = useState<DisposalRequest | null>(null);
  const [disposalRejectionReason, setDisposalRejectionReason] = useState('');

  const equipmentQuery = useQuery({
    queryKey: ['equipments'],
    queryFn: () => api.get<Equipment[]>('/api/equipments')
  });
  const { data: equipments = [] } = equipmentQuery;
  const departmentQuery = useQuery({
    queryKey: ['inventory-departments', user.username, user.role, user.department],
    queryFn: () => api.get<string[]>('/api/inventory/departments'),
    enabled: isHcth,
  });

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

  function selectSite(next: AssetSite | null) {
    if (site === next) return;
    setAuditDepartment('');
    setSearchParams(current => {
      const params = new URLSearchParams(current);
      if (next) params.set('site', next);
      else params.delete('site');
      params.delete('report');
      return params;
    });
  }

  function openReport(id: string, report = audits.find(a => a._id === id)) {
    setSearchParams(current => {
      const params = new URLSearchParams(current);
      params.set('report', id);
      const currentSite = readAssetSite(params.get('site'));
      const sites = new Set(report ? reportDepartments(report).map(getDepartmentSite) : []);
      if (currentSite && !sites.has(currentSite)) {
        const [target] = sites;
        if (sites.size === 1 && target) params.set('site', target);
        else params.delete('site');
      }
      return params;
    }, { preventScrollReset: true });
    requestAnimationFrame(() => document.getElementById('inventory-audit-' + id)?.scrollIntoView({ block: 'start' }));
  }

  const createAuditMutation = useMutation({
    mutationFn: (payload: CreateInventoryPayload) => api.post<CreateInventoryResult, CreateInventoryPayload>('/api/inventory/audits', payload),
    onSuccess: (created) => {
      queryClient.setQueryData<InventoryAudit[]>(['inventory-audits'], (current = []) => {
        const existing = current.find(report => report._id === created._id);
        if (existing && (existing.revision ?? 0) > (created.revision ?? 0)) return current;
        return [created, ...current.filter(report => report._id !== created._id)];
      });
      void queryClient.invalidateQueries({ queryKey: ['inventory-audits'] });
      if (created.campaignId && created.recountOf) void queryClient.invalidateQueries({ queryKey: ['inventory-campaigns'] });
      openReport(created._id, created);
      toast.success(created.creationOutcome === 'existing' ? 'Đã mở biên bản hiện có' : 'Đã lập biên bản kiểm kê');
    },
    onError: (err: unknown) => {
      if (err instanceof ApiError && err.status === 409) void auditQuery.refetch();
      toast.error(getErrorMessage(err, 'Lỗi lập kiểm kê'));
    },
  });


  const createDisposalMutation = useMutation({
    mutationFn: (payload: CreateDisposalPayload) => api.post<DisposalRequest, CreateDisposalPayload>('/api/inventory/disposals', payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['disposals'] });
      setDisposalReason('');
      setInspectionFinding('');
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
  const activeEquipments = equipments.filter((eq) => eq.status !== 'Thanh lý');
  const departments = departmentQuery.data ?? [];
  const siteDepartments = site ? departments.filter(d => getDepartmentSite(d) === site) : departments;
  const siteAudits = site ? audits.filter(a => reportDepartments(a).some(d => getDepartmentSite(d) === site)) : audits;
  const siteEquipmentCount = site ? equipments.filter(eq => getDepartmentSite(eq.department) === site).length : equipments.length;
  const samePeriod = audits.filter(report => report.department === auditDepartment
    && inventoryPeriodKey(report.period || '') === inventoryPeriodKey(auditPeriod));
  const departmentReports = samePeriod.filter(report => report.creationScope === 'department');
  const superseded = new Set(departmentReports.map(report => report.recountOf));
  const currentReport = departmentReports.find(report => !superseded.has(report._id));
  const oldReports = samePeriod.filter(report => !report.creationScope);
  const canStart = Boolean(auditDepartment && auditTitle.trim() && auditPeriod.trim());
  const metadata = { title: auditTitle.trim(), period: auditPeriod.trim(), department: auditDepartment };

  const createDisposal = () => {
    if (!selectedEquipment) return toast.error('Chọn thiết bị cần thanh lý.');
    const equipmentId = selectedEquipment._id;
    if (!equipmentId) return toast.error('Tài sản chưa có định danh hợp lệ; vui lòng tải lại danh mục.');
    if (!disposalReason.trim()) return toast.error('Nhập lý do thanh lý.');
    if (!inspectionFinding.trim()) return toast.error('Ghi kết quả HCTH đã kiểm tra hiện vật.');
    createDisposalMutation.mutate({
      equipmentId,
      reason: disposalReason,
      inspectionFinding: inspectionFinding.trim(),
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

      {isHcth && departmentQuery.isError && <QueryErrorState message="Chưa tải được danh sách đơn vị để mở kỳ hoặc lập biên bản."
        onRetry={() => { void departmentQuery.refetch(); }} isRetrying={departmentQuery.isFetching} />}
      <div className="space-y-2">
        <AssetSiteSelector label="Cơ sở kiểm kê" site={site} onChange={selectSite} />
        {isHcth && <Link to={'/equipment?create=1' + (site ? '&site=' + site : '')}
          className="mr-3 inline-flex min-h-11 items-center rounded-md border px-3 text-sm font-medium hover:bg-accent">
          Thêm thiết bị vào danh mục
        </Link>}
        {equipmentQuery.isSuccess && <Link to={site ? '/equipment?site=' + site : '/equipment'}
          className="inline-flex min-h-11 items-center rounded-md text-sm font-medium text-primary underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-ring">
          Xem {siteEquipmentCount.toLocaleString('vi-VN')} thiết bị trong danh mục{site && ' · ' + siteNames[site]}
        </Link>}
      </div>
      {(isHcth || user.role === 'DIRECTOR') && <InventoryConditionDrafts key={site ?? 'all'} editable={isHcth} site={site} />}
      {(isHcth || user.role === 'DIRECTOR') && <InventoryCampaignPanel departments={departments} site={site} editable={isHcth} audits={audits} openReport={openReport} />}
      {isHcth && (
        <div className="grid md:grid-cols-2 gap-4">
          <form onSubmit={event => {
            event.preventDefault();
            if (createAuditMutation.isPending) return;
            if (currentReport) return openReport(currentReport._id);
            if (!canStart) return;
            if (oldReports.length && !window.confirm('Kỳ này có biên bản cũ. Anh/chị đã đối chiếu và muốn lập thêm biên bản cho toàn đơn vị?')) return;
            createAuditMutation.mutate({ ...metadata, reviewedPreviousReports: oldReports.length > 0 });
          }} className="rounded-xl border bg-card p-5 space-y-3">
            <h2 className="font-semibold">Lập biên bản kiểm kê</h2>
            <label className="block text-sm">Đơn vị kiểm kê
              <select required value={auditDepartment} onChange={e => setAuditDepartment(e.target.value)} className="mt-1 min-h-11 w-full rounded border bg-white px-3">
                <option value="">Chọn đơn vị</option>
                {siteDepartments.map(department => <option key={department}>{department}</option>)}
              </select>
            </label>
            <label className="block text-sm">Tên biên bản<input required={!currentReport} maxLength={500} value={auditTitle} onChange={e => setAuditTitle(e.target.value)} className="mt-1 min-h-11 w-full rounded border px-3" /></label>
            <label className="block text-sm">Kỳ kiểm kê<input required maxLength={100} value={auditPeriod} onChange={e => setAuditPeriod(e.target.value)} className="mt-1 min-h-11 w-full rounded border px-3" /></label>
            {auditDepartment && (auditQuery.isPending ? <p role="status" className="text-sm text-muted-foreground">Đang tải biên bản của đơn vị…</p> :
              <InventoryDepartmentPreview key={auditDepartment + (currentReport?._id ?? '')} department={auditDepartment} report={currentReport}
                activeEquipments={equipmentQuery.data === undefined ? undefined : activeEquipments} />)}
            {currentReport && <p className="text-sm">Biên bản của đơn vị trong kỳ này: {currentReport.title} · {currentReport.status}</p>}
            {!currentReport && oldReports.length > 0 && <div className="space-y-1 text-sm">
              <p>Kỳ này đã có biên bản cũ. Mở để đối chiếu phạm vi trước khi lập thêm.</p>
              {oldReports.map(report => <button key={report._id} type="button" onClick={() => openReport(report._id)}
                className="block min-h-11 text-left underline">Mở {report.title} · {report.status}</button>)}
            </div>}
            <button type="submit" disabled={createAuditMutation.isPending || loadingAudits || (!currentReport && !canStart)} className="min-h-11 rounded-md bg-emerald-700 px-4 text-sm font-medium text-white disabled:opacity-50">
              {createAuditMutation.isPending ? 'Đang mở biên bản…' : currentReport ? 'Mở biên bản hiện có' : oldReports.length ? 'Lập riêng biên bản toàn đơn vị' : 'Lập biên bản theo đơn vị'}
            </button>
            {currentReport?.status === 'Hoàn tất' && <button type="button"
              disabled={!canStart || createAuditMutation.isPending} className="ml-2 min-h-11 rounded-md border px-4 text-sm disabled:opacity-50"
              onClick={() => {
                if (window.confirm(`Lập biên bản kiểm kê lại cho ${auditDepartment}, kỳ ${auditPeriod.trim()}? Biên bản đã chốt vẫn được lưu.`)) {
                  createAuditMutation.mutate({ ...metadata, recountOf: currentReport._id });
                }
              }}>Lập biên bản kiểm kê lại</button>}
          </form>

          <div className="rounded-xl border bg-card p-5 space-y-3">
            <h2 className="font-semibold">Lập hồ sơ thanh lý</h2>
            <select value={selectedCode} onChange={e => setSelectedCode(e.target.value)} className="w-full border rounded px-3 py-2 text-sm">
              <option value="">Chọn thiết bị</option>
              {activeEquipments.map((eq) => <option key={eq.code} value={eq.code}>{eq.code} - {eq.name}</option>)}
            </select>
            <textarea value={disposalReason} onChange={e => setDisposalReason(e.target.value)} className="w-full border rounded px-3 py-2 text-sm min-h-20" placeholder="Lý do thanh lý"></textarea>
            <label className="block text-sm">Kết quả kiểm tra hiện vật của HCTH<textarea required maxLength={3000} value={inspectionFinding} onChange={e => setInspectionFinding(e.target.value)} className="min-h-16 w-full rounded border px-3 py-2" /></label>
            <button onClick={createDisposal} disabled={createDisposalMutation.isPending} className="bg-red-600 text-white rounded-md px-4 py-2 text-sm hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50">
              {createDisposalMutation.isPending ? 'Đang lập...' : 'Lập hồ sơ'}
            </button>
          </div>
        </div>
      )}

      <div className="space-y-6">
        <DisposalFieldPanel user={user} equipments={equipments} />
        <section className="rounded-xl border bg-card" aria-labelledby="inventory-audits-heading">
          <h2 id="inventory-audits-heading" className="p-4 font-semibold">Biên bản kiểm kê{site && ' · ' + siteNames[site]}</h2>
          {!loadingAudits && <InventoryPeriodExport key={site ?? 'all'} audits={siteAudits} />}
          {loadingAudits && <p className="p-4" role="status">Đang tải biên bản…</p>}
          {siteAudits.map(audit => <InventoryAuditCard key={audit._id} audit={audit} user={user}
            open={openedAuditId === audit._id} onToggle={() => {
              if (openedAuditId !== audit._id) return openReport(audit._id, audit);
              setSearchParams(current => { const params = new URLSearchParams(current); params.delete('report'); return params; }, { preventScrollReset: true });
            }} />)}
          {!loadingAudits && siteAudits.length === 0 && <p className="p-4 text-muted-foreground">Chưa có biên bản kiểm kê{site && ' tại ' + siteNames[site]}.</p>}
        </section>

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
              {item.status === 'Đã thanh lý' && <InventoryCustodyPanel record={item} kind="disposals" />}
              <DisposalEvidence record={item} user={user} canApprove={canApprove} />
              <div className="flex gap-2">
                {canApprove && item.status === 'Chờ duyệt' && (
                  <>
                    <button disabled={updateDisposalMutation.isPending} onClick={() => { setRejectingDisposal(item); setDisposalRejectionReason(''); }} className="inline-flex items-center gap-1 text-xs bg-red-100 text-red-700 rounded px-2 py-1 disabled:cursor-not-allowed disabled:opacity-50"><XCircle className="w-3 h-3" /> Từ chối</button>
                  </>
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

    </div>
  );
}
