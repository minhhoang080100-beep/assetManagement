import React, { useMemo, useState } from 'react';
import { ClipboardList, Plus, Printer, Trash2, X } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useReactToPrint } from 'react-to-print';
import { useOutletContext } from 'react-router-dom';
import toast from 'react-hot-toast';
import { useForm, useWatch } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import api from '../lib/api';
import { canApproveScope, isHcthRole } from '../lib/access';
import { getErrorMessage } from '../lib/errors';
import type { AuthUser, Equipment, MaintenanceItem, MaintenancePlan, RepairAcceptance, UploadResponse } from '../lib/types';
import { formatStoredDate, formatVietnamDateInput } from '../lib/storedDate';
import QueryErrorState from '../components/QueryErrorState';
import AttachmentLink from '../components/AttachmentLink';

const schema = z.object({
  title: z.string().min(1, 'Nhập tiêu đề kế hoạch'),
  period: z.string().min(1, 'Nhập kỳ bảo dưỡng'),
  planYear: z.number().int().min(2020).max(2100),
  estimatedBudget: z.number().min(0, 'Dự toán không được âm'),
  budgetSource: z.string().min(1, 'Nhập nguồn kinh phí'),
  latePlanningReason: z.string().optional(),
});
type PlanForm = z.infer<typeof schema>;
type DraftItem = { equipmentId: string; content: string; scheduledDate: string; manufacturerRecommendation: string };
type PlanPayload = PlanForm & { items: Array<Omit<DraftItem, 'scheduledDate'> & { scheduledDate: string }> };
type CompletionPayload = {
  result: string; performedBy: string; completedDate: string; note?: string;
  acceptance?: RepairAcceptance; inspection?: MaintenanceItem['inspection'];
  requiresRepair?: boolean; repairIssue?: string; repairRequestType?: 'Sửa chữa' | 'Thay thế linh kiện';
};
interface OutletCtx { user: AuthUser }
const newItem = (): DraftItem => ({ equipmentId: '', content: '', scheduledDate: '', manufacturerRecommendation: '' });
const newAcceptance = (): Partial<RepairAcceptance> => ({
  testedBy: '', receiverName: '', technicalCondition: '',
  acceptanceNote: '', acceptanceDate: formatVietnamDateInput(), attachment: '',
});

export default function MaintenancePlanPage() {
  const { user } = useOutletContext<OutletCtx>();
  const isHcth = isHcthRole(user.role);
  const canApprove = canApproveScope(user, 'MAINTENANCE');
  const queryClient = useQueryClient();
  const printRef = React.useRef<HTMLDivElement | null>(null);
  const [selectedPlan, setSelectedPlan] = useState<MaintenancePlan | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [editingPlan, setEditingPlan] = useState<MaintenancePlan | null>(null);
  const [draftItems, setDraftItems] = useState<DraftItem[]>([newItem()]);
  const [draftError, setDraftError] = useState('');
  const [rejectPlan, setRejectPlan] = useState<MaintenancePlan | null>(null);
  const [rejectionReason, setRejectionReason] = useState('');
  const [noticePlan, setNoticePlan] = useState<MaintenancePlan | null>(null);
  const [noticeDate, setNoticeDate] = useState(() => formatVietnamDateInput());
  const [noticeAttachment, setNoticeAttachment] = useState('');
  const [noticeNote, setNoticeNote] = useState('');
  const [uploading, setUploading] = useState(false);
  const [completion, setCompletion] = useState<{ plan: MaintenancePlan; item: MaintenanceItem } | null>(null);
  const [result, setResult] = useState('');
  const [performedBy, setPerformedBy] = useState('');
  const [completedDate, setCompletedDate] = useState(() => formatVietnamDateInput());
  const [completionNote, setCompletionNote] = useState('');
  const [acceptance, setAcceptance] = useState<Partial<RepairAcceptance>>(newAcceptance());
  const [requiresRepair, setRequiresRepair] = useState(false);
  const [testResult, setTestResult] = useState<'' | 'Đạt' | 'Không đạt' | 'Chưa thể chạy thử'>('');
  const [repairRequestType, setRepairRequestType] = useState<'Sửa chữa' | 'Thay thế linh kiện'>('Sửa chữa');
  const handoff = testResult === 'Không đạt' || testResult === 'Chưa thể chạy thử';
  const createRepair = handoff || requiresRepair;
  const [repairIssue, setRepairIssue] = useState('');
  const [completionErrors, setCompletionErrors] = useState<string[]>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const { control, register, handleSubmit, reset, formState: { errors } } = useForm<PlanForm>({
    resolver: zodResolver(schema),
    defaultValues: { title: '', period: '', planYear: new Date().getFullYear(), estimatedBudget: 0, budgetSource: 'Nguồn kinh phí sản xuất kinh doanh', latePlanningReason: '' },
  });
  const watchedPlanYear = useWatch({ control, name: 'planYear' });
  const isLatePlanningYear = Number.isInteger(watchedPlanYear) && nowMs > Date.UTC(watchedPlanYear, 2, 31, 16, 59, 59, 999);
  React.useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const handlePrint = useReactToPrint({ contentRef: printRef, documentTitle: 'Ke_Hoach_Bao_Duong_BM_05_07' });
  const planQuery = useQuery({ queryKey: ['maintenance-plans'], queryFn: () => api.get<MaintenancePlan[]>('/api/maintenance-plans') });
  const equipmentQuery = useQuery({ queryKey: ['equipments'], queryFn: () => api.get<Equipment[]>('/api/equipments') });
  const { data: plans = [], isLoading } = planQuery;
  const { data: equipment = [] } = equipmentQuery;
  const choices = useMemo(() => equipment.filter((item) => item._id && item.status !== 'Thanh lý'), [equipment]);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['maintenance-plans'] });
  const showError = (error: unknown, fallback: string) => toast.error(getErrorMessage(error, fallback));

  const createMutation = useMutation({
    mutationFn: (data: PlanPayload) => api.post<MaintenancePlan, PlanPayload>('/api/maintenance-plans', data),
    onSuccess: () => { refresh(); setShowCreate(false); setEditingPlan(null); reset(); setDraftItems([newItem()]); toast.success('Đã tạo kế hoạch bảo dưỡng'); },
    onError: (error: unknown) => showError(error, 'Lỗi tạo kế hoạch'),
  });
  const editMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: PlanPayload }) => api.patch<MaintenancePlan, PlanPayload>(`/api/maintenance-plans/${id}`, data),
    onSuccess: () => { refresh(); setShowCreate(false); setEditingPlan(null); reset(); setDraftItems([newItem()]); toast.success('Đã lưu nội dung điều chỉnh; kế hoạch trở lại trạng thái Đang lập'); },
    onError: (error: unknown) => showError(error, 'Lỗi điều chỉnh kế hoạch'),
  });
  const planMutation = useMutation({
    mutationFn: ({ id, status, rejectionReason: reason }: { id: string; status: MaintenancePlan['status']; rejectionReason?: string }) => api.put<MaintenancePlan, { status: MaintenancePlan['status']; rejectionReason?: string }>(`/api/maintenance-plans/${id}`, { status, rejectionReason: reason }),
    onSuccess: () => { refresh(); setRejectPlan(null); setRejectionReason(''); toast.success('Đã cập nhật kế hoạch'); },
    onError: (error: unknown) => showError(error, 'Lỗi cập nhật kế hoạch'),
  });
  const noticeMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: { noticeDate: string; attachment: string; note?: string } }) => api.post<MaintenancePlan, typeof data>(`/api/maintenance-plans/${id}/notice`, data),
    onSuccess: () => { refresh(); setNoticePlan(null); toast.success('Đã ghi nhận thông báo trước bảo dưỡng'); },
    onError: (error: unknown) => showError(error, 'Lỗi ghi nhận thông báo'),
  });
  const completeMutation = useMutation({
    mutationFn: ({ planId, itemId, data }: { planId: string; itemId: string; data: CompletionPayload }) => api.put<MaintenancePlan, CompletionPayload>(`/api/maintenance-plans/${planId}/items/${itemId}`, data),
    onSuccess: (_, { data }) => {
      refresh();
      for (const key of ['repairs', 'equipments', 'notifications']) void queryClient.invalidateQueries({ queryKey: [key] });
      setCompletion(null);
      toast.success(data.inspection ? 'Đã dừng bảo dưỡng và lập phiếu sửa chữa' : 'Đã nghiệm thu hạng mục');
    },
    onError: (error: unknown) => showError(error, 'Chưa lưu được kết quả bảo dưỡng'),
  });
  const archiveMutation = useMutation({
    mutationFn: (id: string) => api.delete<{ message: string }>(`/api/maintenance-plans/${id}`),
    onSuccess: () => { refresh(); toast.success('Đã lưu trữ kế hoạch'); },
    onError: (error: unknown) => showError(error, 'Lỗi lưu trữ kế hoạch'),
  });

  const upload = async (file: File) => { const form = new FormData(); form.append('file', file); return (await api.upload<UploadResponse>('/api/upload', form)).url; };
  const fmtDate = (value?: string) => formatStoredDate(value, '—');
  const fmtMoney = (value?: number) => `${(value || 0).toLocaleString('vi-VN')} VNĐ`;
  const updateDraft = <K extends keyof DraftItem>(index: number, key: K, value: DraftItem[K]) => setDraftItems((items) => items.map((item, i) => i === index ? { ...item, [key]: value } : item));

  const openCreatePlan = () => {
    setEditingPlan(null);
    reset({ title: '', period: '', planYear: new Date().getFullYear(), estimatedBudget: 0, budgetSource: 'Nguồn kinh phí sản xuất kinh doanh', latePlanningReason: '' });
    setDraftItems([newItem()]);
    setDraftError('');
    setShowCreate(true);
  };
  const openEditPlan = (plan: MaintenancePlan) => {
    setEditingPlan(plan);
    reset({
      title: plan.title,
      period: plan.period,
      planYear: plan.planYear || new Date().getFullYear(),
      estimatedBudget: plan.estimatedBudget || 0,
      budgetSource: plan.budgetSource || '',
      latePlanningReason: plan.latePlanningReason || '',
    });
    setDraftItems(plan.items.map((item) => ({
      equipmentId: String(item.equipmentId || choices.find((equipmentItem) => [equipmentItem.code, equipmentItem.legacyCode].includes(item.equipmentCode))?._id || ''),
      content: item.content,
      scheduledDate: item.scheduledDate ? new Date(item.scheduledDate).toISOString().slice(0, 10) : '',
      manufacturerRecommendation: item.manufacturerRecommendation || '',
    })));
    setDraftError('');
    setShowCreate(true);
  };
  const closePlanForm = () => { setShowCreate(false); setEditingPlan(null); setDraftError(''); };
  const submitPlan = (form: PlanForm) => {
    const items = draftItems.filter((item) => item.equipmentId && item.content.trim() && item.scheduledDate);
    if (!items.length) return setDraftError('Chọn ít nhất một thiết bị, nội dung và ngày bảo dưỡng.');
    if (new Set(items.map((item) => item.equipmentId)).size !== items.length) return setDraftError('Mỗi thiết bị chỉ được lập một lần trong kế hoạch.');
    const latePlanning = nowMs > Date.UTC(form.planYear, 2, 31, 16, 59, 59, 999);
    if (latePlanning && !form.latePlanningReason?.trim()) return setDraftError('Kế hoạch được lập/điều chỉnh sau 31/03; vui lòng nhập lý do chậm lập kế hoạch.');
    setDraftError('');
    const data: PlanPayload = { ...form, latePlanningReason: latePlanning ? form.latePlanningReason?.trim() : undefined, items: items.map((item) => ({ ...item, scheduledDate: new Date(item.scheduledDate).toISOString() })) };
    if (editingPlan) editMutation.mutate({ id: editingPlan._id, data });
    else createMutation.mutate(data);
  };
  const openNotice = (plan: MaintenancePlan) => { setNoticePlan(plan); setNoticeDate(formatVietnamDateInput()); setNoticeAttachment(''); setNoticeNote(''); };
  const submitNotice = () => {
    if (!noticePlan || !noticeDate || !noticeAttachment) return toast.error('Chọn ngày và tải tài liệu thông báo.');
    const times = noticePlan.items.map((item) => new Date(item.scheduledDate || '').getTime()).filter(Number.isFinite);
    const earliest = times.length ? Math.min(...times) : NaN;
    if (Number.isFinite(earliest) && new Date(noticeDate).getTime() > earliest - 3 * 86_400_000) return toast.error('Thông báo phải trước lịch bảo dưỡng sớm nhất ít nhất 03 ngày.');
    noticeMutation.mutate({ id: noticePlan._id, data: { noticeDate: new Date(noticeDate).toISOString(), attachment: noticeAttachment, note: noticeNote || undefined } });
  };
  const openCompletion = (plan: MaintenancePlan, item: MaintenanceItem) => {
    setCompletion({ plan, item }); setResult(''); setPerformedBy(''); setCompletedDate(formatVietnamDateInput()); setCompletionNote('');
    setAcceptance({ ...newAcceptance(), testedBy: user.fullName }); setRequiresRepair(false); setRepairIssue(''); setCompletionErrors([]);
    setTestResult(''); setRepairRequestType('Sửa chữa');
  };
  const submitCompletion = () => {
    if (!completion) return;
    const a = acceptance; const validation: string[] = [];
    if (!completion.item._id) validation.push('Hạng mục thiếu mã dữ liệu.');
    if (!result.trim()) validation.push('Nhập kết quả bảo dưỡng.');
    if (!performedBy.trim()) validation.push('Nhập người/đơn vị thực hiện.');
    if (!completedDate) validation.push('Nhập ngày thực hiện.');
    if (!testResult) validation.push('Chọn kết quả kiểm tra vận hành.');
    if (!a.testedBy?.trim()) validation.push('Nhập người kiểm tra.');
    if (testResult === 'Đạt' && (!a.receiverName?.trim() || !a.technicalCondition?.trim() || !a.acceptanceNote?.trim() || !a.acceptanceDate || !a.attachment)) validation.push('Hoàn thành đủ thông tin và file BM.05.03 đã ký.');
    if (createRepair && !repairIssue.trim()) validation.push('Mô tả hư hỏng để lập BM.05.04.');
    setCompletionErrors(validation); if (validation.length) return;
    completeMutation.mutate({ planId: completion.plan._id, itemId: completion.item._id!, data: {
      result: result.trim(), performedBy: performedBy.trim(), completedDate, note: completionNote || undefined,
      ...(handoff ? { inspection: { testResult, testedBy: a.testedBy!.trim() } } : {
        acceptance: { testedBy: a.testedBy!, receiverName: a.receiverName!, technicalCondition: a.technicalCondition!, testResult: 'Đạt', acceptanceNote: a.acceptanceNote!, acceptanceDate: a.acceptanceDate!, attachment: a.attachment! },
      }),
      ...(createRepair ? { requiresRepair: true, repairRequestType, repairIssue: repairIssue.trim() } : {}),
    } });
  };

  if (planQuery.isError || equipmentQuery.isError) {
    return (
      <QueryErrorState
        message="Không thể tải đủ kế hoạch bảo dưỡng và danh mục tài sản. Vui lòng thử lại trước khi thao tác."
        onRetry={() => { void Promise.all([planQuery.refetch(), equipmentQuery.refetch()]); }}
        isRetrying={planQuery.isFetching || equipmentQuery.isFetching}
      />
    );
  }

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div><h1 className="text-3xl font-bold tracking-tight flex items-center gap-2"><ClipboardList className="w-8 h-8 text-blue-600" /> Kế hoạch Bảo dưỡng</h1><p className="text-muted-foreground mt-1">Lập kế hoạch, thông báo và nghiệm thu từng thiết bị theo BM.HCTH.05.07.</p></div>
        {isHcth && <button onClick={openCreatePlan} disabled={createMutation.isPending || editMutation.isPending} className="inline-flex items-center rounded-md text-sm font-medium bg-blue-600 text-white hover:bg-blue-700 h-10 px-4 disabled:cursor-not-allowed disabled:opacity-50"><Plus className="mr-2 h-4 w-4" /> Lập Kế hoạch mới</button>}
      </div>
      {user.role === 'DEPUTY_DIRECTOR' && !canApprove && <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">Chưa có ủy quyền bảo dưỡng còn hiệu lực; các nút phê duyệt được ẩn.</div>}
      <div className="space-y-4">
        {isLoading ? <div className="p-8 text-center text-muted-foreground">Đang tải dữ liệu...</div> : plans.length === 0 ? <div className="p-8 text-center text-muted-foreground border rounded-xl">Chưa có kế hoạch bảo dưỡng.</div> : plans.map((plan) => (
          <article key={plan._id} className="rounded-xl border bg-card p-5 space-y-4">
            <header className="flex justify-between gap-3 border-b pb-3"><div><h2 className="font-bold text-lg text-blue-700">{plan.title}</h2><p className="text-sm text-muted-foreground">Kỳ {plan.period} • Năm {plan.planYear} • Dự toán {fmtMoney(plan.estimatedBudget)}</p><p className="text-xs text-muted-foreground">Nguồn: {plan.budgetSource || 'Chưa khai báo'}</p>{plan.approvedBy && <p className="text-xs mt-1">Người phê duyệt kế hoạch: {plan.approvedBy}{plan.approvedDate && ` • ${fmtDate(plan.approvedDate)}`}</p>}{plan.rejectionReason && <div className="text-xs text-red-700 mt-1"><p>Lý do từ chối: {plan.rejectionReason}</p>{(plan.rejectedBy || plan.rejectedDate) && <p className="opacity-80">{plan.rejectedBy ? `Người từ chối: ${plan.rejectedBy}` : ''}{plan.rejectedDate ? ` • ${fmtDate(plan.rejectedDate)}` : ''}</p>}</div>}{(plan.notification?.noticeDate || plan.noticeDate) && <p className="text-xs text-emerald-700 mt-1">Đã thông báo: {fmtDate(plan.notification?.noticeDate || plan.noticeDate)}</p>}<AttachmentLink path={plan.notification?.attachment} label="Tài liệu thông báo" className="mt-1 inline-flex min-h-11 items-center gap-1 rounded-md px-2 text-xs font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-60" /></div><span className={`h-fit text-xs font-semibold px-2.5 py-1 rounded-full ${plan.status === 'Chờ duyệt' ? 'bg-yellow-100 text-yellow-700' : plan.status === 'TGĐ phê duyệt' ? 'bg-blue-100 text-blue-700' : plan.status === 'Từ chối' ? 'bg-red-100 text-red-700' : plan.status === 'Đã thực hiện' ? 'bg-green-100 text-green-700' : 'bg-slate-100 text-slate-700'}`}>{plan.status}</span></header>
            <div className="overflow-auto"><table className="w-full text-sm"><thead><tr className="border-b"><th className="text-left p-2">Thiết bị</th><th className="text-left p-2">Nội dung</th><th className="text-left p-2">Lịch</th><th className="text-left p-2">Trạng thái</th><th className="text-right p-2">Thao tác</th></tr></thead><tbody>{plan.items.map((item, index) => <tr key={item._id || index} className="border-b last:border-0"><td className="p-2"><p className="font-medium">{item.equipmentName}</p><p className="font-mono text-xs text-muted-foreground">{item.equipmentCode}</p></td><td className="p-2"><p>{item.content}</p>{item.manufacturerRecommendation && <p className="text-xs text-muted-foreground">Khuyến nghị NSX: {item.manufacturerRecommendation}</p>}</td><td className="p-2">{fmtDate(item.scheduledDate)}</td><td className="p-2"><span className={`text-xs px-2 py-0.5 rounded-full ${item.status === 'Đã thực hiện' ? 'bg-green-100 text-green-700' : item.status === 'Đã chuyển sửa chữa' ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-700'}`}>{item.status || 'Chưa thực hiện'}</span>{item.inspection?.testResult && <p className="text-xs mt-1">Kiểm tra: {item.inspection.testResult} • {item.inspection.testedBy}</p>}{item.result && <p className="text-xs mt-1">{item.result}</p>}{item.repairRequestCode && <p className="text-xs mt-1">Phiếu {item.repairRequestCode} • {item.repairIssue}</p>}<AttachmentLink path={item.acceptance?.attachment} label="Biên bản nghiệm thu" className="mt-1 inline-flex min-h-11 items-center gap-1 rounded-md px-2 text-xs font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-60" /></td><td className="p-2 text-right">{isHcth && plan.status === 'TGĐ phê duyệt' && (plan.notification?.noticeDate || plan.noticeDate) && (!item.status || item.status === 'Chưa thực hiện') && <button onClick={() => openCompletion(plan, item)} disabled={completeMutation.isPending} className="text-xs bg-emerald-100 text-emerald-700 rounded px-2 py-1 disabled:cursor-not-allowed disabled:opacity-50">Ghi kết quả</button>}</td></tr>)}</tbody></table></div>
            <footer className="flex justify-end gap-2 flex-wrap">
              {isHcth && plan.status === 'Đang lập' && <><button onClick={() => openEditPlan(plan)} disabled={editMutation.isPending || planMutation.isPending} className="text-sm bg-slate-100 text-slate-700 rounded px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-50">Sửa nội dung</button><button onClick={() => planMutation.mutate({ id: plan._id, status: 'Chờ duyệt' })} disabled={planMutation.isPending} className="text-sm bg-yellow-100 text-yellow-700 rounded px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-50">{planMutation.isPending ? 'Đang xử lý...' : 'Trình duyệt'}</button></>}
              {isHcth && plan.status === 'Từ chối' && <button onClick={() => openEditPlan(plan)} disabled={editMutation.isPending} className="text-sm bg-slate-100 text-slate-700 rounded px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-50">Điều chỉnh theo ý kiến</button>}
              {canApprove && plan.status === 'Chờ duyệt' && <><button onClick={() => planMutation.mutate({ id: plan._id, status: 'TGĐ phê duyệt' })} disabled={planMutation.isPending} className="text-sm bg-blue-100 text-blue-700 rounded px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-50">{planMutation.isPending ? 'Đang xử lý...' : '✓ Phê duyệt'}</button><button onClick={() => setRejectPlan(plan)} disabled={planMutation.isPending} className="text-sm bg-red-100 text-red-700 rounded px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-50">Từ chối</button></>}
              {isHcth && plan.status === 'TGĐ phê duyệt' && !(plan.notification?.noticeDate || plan.noticeDate) && <button onClick={() => openNotice(plan)} disabled={noticeMutation.isPending} className="text-sm bg-cyan-100 text-cyan-700 rounded px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-50">Thông báo trước 03 ngày</button>}
              <button onClick={() => { setSelectedPlan(plan); setTimeout(() => handlePrint(), 100); }} className="p-2 text-blue-600" aria-label={`In ${plan.title}`}><Printer className="w-4 h-4" /></button>
              {isHcth && plan.status === 'Đang lập' && <button onClick={() => confirm(`Lưu trữ "${plan.title}"?`) && archiveMutation.mutate(plan._id)} disabled={archiveMutation.isPending} className="p-2 text-red-600 disabled:cursor-not-allowed disabled:opacity-50" aria-label={`Lưu trữ ${plan.title}`}><Trash2 className="w-4 h-4" /></button>}
            </footer>
          </article>
        ))}
      </div>

      {showCreate && (
        <div className="fixed inset-0 z-50 bg-background/80 flex items-center justify-center p-4">
          <div className="bg-card w-full max-w-3xl rounded-xl border shadow-lg overflow-hidden">
            <div className="p-6 border-b flex justify-between">
              <div><h2 className="text-xl font-bold">{editingPlan ? 'Điều chỉnh Kế hoạch Bảo dưỡng' : 'Lập Kế hoạch Bảo dưỡng (BM.05.07)'}</h2>{editingPlan?.rejectionReason && <p className="text-sm text-red-700 mt-1">Ý kiến trả lại: {editingPlan.rejectionReason}</p>}</div>
              <button onClick={closePlanForm} disabled={createMutation.isPending || editMutation.isPending} className="min-h-10 min-w-10 rounded-md disabled:cursor-not-allowed disabled:opacity-50" aria-label="Đóng"><X className="w-5 h-5 mx-auto" /></button>
            </div>
            <form onSubmit={handleSubmit(submitPlan)}>
              <div className="p-6 space-y-4 max-h-[70vh] overflow-auto">
                {(draftError || Object.keys(errors).length > 0) && <div role="alert" className="border border-red-200 bg-red-50 text-red-800 rounded p-3 text-sm">{draftError || 'Vui lòng kiểm tra các trường bắt buộc.'}</div>}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="text-sm">Tiêu đề *<input {...register('title')} className="w-full h-10 border rounded px-3 mt-1" /></label>
                  <label className="text-sm">Kỳ *<input {...register('period')} className="w-full h-10 border rounded px-3 mt-1" /></label>
                  <label className="text-sm">Năm *<input type="number" {...register('planYear', { valueAsNumber: true })} className="w-full h-10 border rounded px-3 mt-1" /></label>
                  <label className="text-sm">Dự toán (VNĐ) *<input type="number" min={0} {...register('estimatedBudget', { valueAsNumber: true })} className="w-full h-10 border rounded px-3 mt-1" /></label>
                </div>
                <label className="block text-sm">Nguồn kinh phí *<input {...register('budgetSource')} className="w-full h-10 border rounded px-3 mt-1" /></label>
                {isLatePlanningYear && <label className="block text-sm">Lý do chậm lập/điều chỉnh sau 31/03 *<textarea {...register('latePlanningReason')} className="w-full min-h-20 border rounded p-3 mt-1" aria-describedby="late-planning-help" /><span id="late-planning-help" className="text-xs text-amber-700">Nội dung này được lưu cùng kế hoạch để giải trình việc lập sau quý I.</span></label>}
                <fieldset className="border border-dashed rounded p-4 space-y-3">
                  <legend className="text-sm font-semibold px-1">Thiết bị *</legend>
                  {draftItems.map((item, index) => <div key={index} className="grid grid-cols-1 sm:grid-cols-12 gap-2 bg-slate-50 p-3 rounded"><label className="sm:col-span-4 text-xs">Thiết bị<select value={item.equipmentId} onChange={e => updateDraft(index, 'equipmentId', e.target.value)} className="w-full h-9 border rounded px-2 text-sm"><option value="">Chọn tài sản</option>{choices.map(e => <option key={e._id} value={e._id}>{e.code} — {e.name}</option>)}</select></label><label className="sm:col-span-3 text-xs">Nội dung<input value={item.content} onChange={e => updateDraft(index, 'content', e.target.value)} className="w-full h-9 border rounded px-2 text-sm" /></label><label className="sm:col-span-3 text-xs">Khuyến nghị NSX<input value={item.manufacturerRecommendation} onChange={e => updateDraft(index, 'manufacturerRecommendation', e.target.value)} className="w-full h-9 border rounded px-2 text-sm" /></label><label className="sm:col-span-2 text-xs">Ngày<input type="date" value={item.scheduledDate} onChange={e => updateDraft(index, 'scheduledDate', e.target.value)} className="w-full h-9 border rounded px-2 text-sm" /></label><button type="button" onClick={() => setDraftItems(items => items.filter((_, itemIndex) => itemIndex !== index))} disabled={createMutation.isPending || editMutation.isPending} className="sm:col-span-12 justify-self-end text-xs text-red-600 disabled:cursor-not-allowed disabled:opacity-50" aria-label={`Xóa thiết bị dòng ${index + 1}`}>Xóa dòng</button></div>)}
                  <button type="button" onClick={() => setDraftItems(items => [...items, newItem()])} disabled={createMutation.isPending || editMutation.isPending} className="text-xs text-blue-600 disabled:cursor-not-allowed disabled:opacity-50">+ Thêm thiết bị</button>
                </fieldset>
              </div>
              <div className="p-6 border-t bg-slate-50 flex justify-end gap-2"><button type="button" onClick={closePlanForm} disabled={createMutation.isPending || editMutation.isPending} className="px-4 py-2 border rounded text-sm disabled:cursor-not-allowed disabled:opacity-50">Hủy</button><button type="submit" disabled={createMutation.isPending || editMutation.isPending} className="px-4 py-2 bg-blue-600 text-white rounded text-sm disabled:cursor-not-allowed disabled:opacity-50">{createMutation.isPending || editMutation.isPending ? 'Đang lưu...' : editingPlan ? 'Lưu điều chỉnh' : 'Tạo kế hoạch'}</button></div>
            </form>
          </div>
        </div>
      )}

      {rejectPlan && <div className="fixed inset-0 z-50 bg-background/80 flex items-center justify-center p-4"><div className="bg-card w-full max-w-md rounded-xl border shadow-lg"><div className="p-6 border-b"><h2 className="text-lg font-bold">Từ chối kế hoạch</h2></div><div className="p-6"><label className="text-sm">Lý do/yêu cầu điều chỉnh *<textarea value={rejectionReason} onChange={e => setRejectionReason(e.target.value)} className="w-full min-h-24 border rounded p-3 mt-1" /></label></div><div className="p-6 border-t flex justify-end gap-2"><button onClick={() => setRejectPlan(null)} disabled={planMutation.isPending} className="px-4 py-2 border rounded text-sm disabled:cursor-not-allowed disabled:opacity-50">Hủy</button><button onClick={() => rejectionReason.trim() ? planMutation.mutate({ id: rejectPlan._id, status: 'Từ chối', rejectionReason: rejectionReason.trim() }) : toast.error('Nhập lý do từ chối.')} disabled={planMutation.isPending} className="px-4 py-2 bg-red-600 text-white rounded text-sm disabled:cursor-not-allowed disabled:opacity-50">{planMutation.isPending ? 'Đang xử lý...' : 'Xác nhận'}</button></div></div></div>}

      {noticePlan && <div className="fixed inset-0 z-50 bg-background/80 flex items-center justify-center p-4"><div className="bg-card w-full max-w-lg rounded-xl border shadow-lg"><div className="p-6 border-b"><h2 className="text-lg font-bold">Thông báo bảo dưỡng</h2><p className="text-sm text-muted-foreground">Gửi đơn vị trước lịch sớm nhất ít nhất 03 ngày.</p></div><div className="p-6 space-y-3"><label className="block text-sm">Ngày thông báo *<input type="date" value={noticeDate} onChange={e => setNoticeDate(e.target.value)} className="w-full h-10 border rounded px-3 mt-1" /></label><label className="block text-sm">Tài liệu thông báo *<input type="file" accept=".pdf,image/*" onChange={async e => { const file = e.target.files?.[0]; if (!file) return; setUploading(true); try { setNoticeAttachment(await upload(file)); toast.success('Đã tải tài liệu'); } catch (error) { showError(error, 'Lỗi tải file'); } finally { setUploading(false); } }} className="w-full mt-1" />{noticeAttachment && <span className="text-xs text-emerald-700">File đã tải</span>}</label><label className="block text-sm">Ghi chú<textarea value={noticeNote} onChange={e => setNoticeNote(e.target.value)} className="w-full min-h-16 border rounded p-3 mt-1" /></label></div><div className="p-6 border-t flex justify-end gap-2"><button onClick={() => setNoticePlan(null)} disabled={noticeMutation.isPending || uploading} className="px-4 py-2 border rounded text-sm disabled:cursor-not-allowed disabled:opacity-50">Hủy</button><button onClick={submitNotice} disabled={noticeMutation.isPending || uploading} className="px-4 py-2 bg-cyan-600 text-white rounded text-sm disabled:cursor-not-allowed disabled:opacity-50">{noticeMutation.isPending || uploading ? 'Đang xử lý...' : 'Ghi nhận'}</button></div></div></div>}

      {completion && (
        <div className="fixed inset-0 z-50 bg-background/80 flex items-center justify-center p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="maintenance-result-title" className="bg-card w-full max-w-2xl rounded-xl border shadow-lg overflow-hidden">
            <div className="p-6 border-b"><h2 id="maintenance-result-title" className="text-lg font-bold">Kết quả bảo dưỡng – {completion.item.equipmentName}</h2></div>
            <div className="p-6 space-y-4 max-h-[68vh] overflow-auto">
              {completionErrors.length > 0 && <div role="alert" className="border border-red-200 bg-red-50 text-red-800 rounded p-3 text-sm"><ul className="list-disc pl-5">{completionErrors.map(error => <li key={error}>{error}</li>)}</ul></div>}
              <label className="block text-sm">Kết quả kiểm tra vận hành *
                <select value={testResult} onChange={e => setTestResult(e.target.value as typeof testResult)} className="w-full h-11 border rounded px-3 mt-1">
                  <option value="">Chọn kết quả</option><option>Đạt</option><option>Không đạt</option><option>Chưa thể chạy thử</option>
                </select>
              </label>
              <label className="block text-sm">Kết quả bảo dưỡng *<textarea value={result} onChange={e => setResult(e.target.value)} className="w-full min-h-20 border rounded p-3 mt-1" /></label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="text-sm">Người/đơn vị thực hiện *<input value={performedBy} onChange={e => setPerformedBy(e.target.value)} className="w-full h-11 border rounded px-3 mt-1" /></label>
                <label className="text-sm">{handoff ? 'Ngày dừng bảo dưỡng' : 'Ngày hoàn thành'} *<input type="date" value={completedDate} onChange={e => setCompletedDate(e.target.value)} className="w-full h-11 border rounded px-3 mt-1" /></label>
              </div>
              <label className="block text-sm">Người kiểm tra *<input value={acceptance.testedBy || ''} onChange={e => setAcceptance({ ...acceptance, testedBy: e.target.value })} className="w-full h-11 border rounded px-3 mt-1" /></label>
              <label className="block text-sm">Ghi chú<input value={completionNote} onChange={e => setCompletionNote(e.target.value)} className="w-full h-11 border rounded px-3 mt-1" /></label>
              {testResult === 'Đạt' && <>
                <fieldset className="border rounded p-4 space-y-3">
                  <legend className="px-1 text-sm font-semibold">Nghiệm thu BM.05.03</legend>
                  <label className="block text-sm">Người nhận *<input value={acceptance.receiverName || ''} onChange={e => setAcceptance({ ...acceptance, receiverName: e.target.value })} className="w-full h-11 border rounded px-3 mt-1" /></label>
                  <label className="block text-sm">Tình trạng kỹ thuật *<input value={acceptance.technicalCondition || ''} onChange={e => setAcceptance({ ...acceptance, technicalCondition: e.target.value })} className="w-full h-11 border rounded px-3 mt-1" /></label>
                  <label className="block text-sm">Kết luận *<textarea value={acceptance.acceptanceNote || ''} onChange={e => setAcceptance({ ...acceptance, acceptanceNote: e.target.value })} className="w-full min-h-16 border rounded p-3 mt-1" /></label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="text-sm">Ngày nghiệm thu *<input type="date" value={acceptance.acceptanceDate || ''} onChange={e => setAcceptance({ ...acceptance, acceptanceDate: e.target.value })} className="w-full h-11 border rounded px-3 mt-1" /></label>
                    <label className="text-sm">Biên bản đã ký *<input type="file" accept=".pdf,image/*" onChange={async e => {
                      const file = e.target.files?.[0]; if (!file) return;
                      setUploading(true);
                      try { const attachment = await upload(file); setAcceptance(current => ({ ...current, attachment })); toast.success('Đã tải biên bản'); }
                      catch (error) { showError(error, 'Lỗi tải file'); } finally { setUploading(false); }
                    }} className="w-full mt-1" />{acceptance.attachment && <span className="text-xs text-emerald-700">File đã tải</span>}</label>
                  </div>
                </fieldset>
                <label className="flex gap-2 items-start border rounded p-3 text-sm"><input type="checkbox" checked={requiresRepair} onChange={e => setRequiresRepair(e.target.checked)} className="mt-1" />Lập thêm phiếu sửa chữa hoặc thay thế linh kiện.</label>
              </>}
              {testResult && createRepair && (
                <fieldset className="border rounded p-4 space-y-3">
                  <legend className="px-1 text-sm font-semibold">Đề nghị sửa chữa BM.HCTH.05.04</legend>
                  <label className="block text-sm">Loại đề nghị<select value={repairRequestType} onChange={e => setRepairRequestType(e.target.value as typeof repairRequestType)} className="w-full h-11 border rounded px-3 mt-1"><option>Sửa chữa</option><option>Thay thế linh kiện</option></select></label>
                  <label className="block text-sm">Mô tả hư hỏng *<textarea value={repairIssue} onChange={e => setRepairIssue(e.target.value)} className="w-full min-h-20 border rounded p-3 mt-1" /></label>
                </fieldset>
              )}
            </div>
            <div className="p-4 border-t flex justify-end gap-2">
              <button onClick={() => setCompletion(null)} disabled={completeMutation.isPending || uploading} className="px-4 min-h-11 border rounded text-sm disabled:opacity-50">Hủy</button>
              <button onClick={submitCompletion} disabled={completeMutation.isPending || uploading} className="px-4 min-h-11 bg-emerald-700 text-white rounded text-sm disabled:opacity-50">
                {completeMutation.isPending || uploading ? 'Đang xử lý...' : handoff ? 'Dừng bảo dưỡng và lập phiếu sửa chữa' : 'Ghi kết quả nghiệm thu'}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="hidden"><div ref={printRef} className="p-10 text-black bg-white" style={{ fontFamily: "'Times New Roman', Times, serif" }}><div className="flex justify-between border-b-2 border-black pb-4 mb-8"><div className="text-center font-bold"><p>CÔNG TY CỔ PHẦN CẢNG NGHỆ TĨNH</p><p>BM.HCTH.05.07</p></div><div className="text-center font-bold"><p>CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM</p><p>Độc lập - Tự do - Hạnh phúc</p></div></div><h1 className="text-xl font-bold text-center uppercase mb-6">Kế hoạch bảo dưỡng máy móc thiết bị</h1><p><strong>Kỳ/Năm:</strong> {selectedPlan?.period} / {selectedPlan?.planYear}</p><p><strong>Dự toán:</strong> {fmtMoney(selectedPlan?.estimatedBudget)}</p><p className="mb-4"><strong>Nguồn kinh phí:</strong> {selectedPlan?.budgetSource}</p><table className="w-full border-collapse border border-black"><thead><tr><th className="border border-black p-2">TT</th><th className="border border-black p-2">Thiết bị</th><th className="border border-black p-2">Mã/Đơn vị</th><th className="border border-black p-2">Nội dung</th><th className="border border-black p-2">Khuyến nghị NSX</th><th className="border border-black p-2">Thời gian</th></tr></thead><tbody>{(selectedPlan?.items || []).map((item, index) => <tr key={item._id || index}><td className="border border-black p-2 text-center">{index + 1}</td><td className="border border-black p-2">{item.equipmentName}</td><td className="border border-black p-2">{item.equipmentCode}<br />{item.department}</td><td className="border border-black p-2">{item.content}</td><td className="border border-black p-2">{item.manufacturerRecommendation}</td><td className="border border-black p-2">{fmtDate(item.scheduledDate)}</td></tr>)}</tbody></table><div className="grid grid-cols-2 gap-8 mt-12 pb-20 text-center font-bold break-inside-avoid"><div><p>TRƯỞNG PHÒNG/ĐƠN VỊ</p><p className="font-normal italic text-sm">(Ký, ghi rõ họ tên)</p></div><div><p>NGƯỜI LẬP</p><p className="font-normal italic text-sm">(Ký, ghi rõ họ tên)</p></div></div></div></div>
    </div>
  );
}
