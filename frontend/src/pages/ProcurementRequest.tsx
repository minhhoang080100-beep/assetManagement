import React, { useEffect, useState, useRef } from 'react';
import { ShoppingCart, X, Printer, FileCheck2, AlertCircle, CalendarClock } from 'lucide-react';
import toast from 'react-hot-toast';
import { useReactToPrint } from 'react-to-print';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useOutletContext } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import api from '../lib/api';
import ProcurementPrintTemplate from '../components/templates/ProcurementPrintTemplate';
import ProcurementPlanPrintTemplate from '../components/templates/ProcurementPlanPrintTemplate';
import ProcurementHandoverPrintTemplate from '../components/templates/ProcurementHandoverPrintTemplate';
import { canApproveScope, isHcthRole } from '../lib/access';
import { EQUIPMENT_TYPE_MAP } from '../lib/constants';
import type { AuthUser, Procurement, ProcurementHandover, ProcurementItem, ProcurementNotice, ProcurementPlan, Quotation, UploadResponse } from '../lib/types';
import { writeWorkbook } from '../lib/excel';
import { getErrorMessage } from '../lib/errors';
import { getAnnualProcurementDeadlines, isAnnualProcurement, normalizeProcurementYear } from '../lib/procurementTimeline';
import { formatStoredDate, formatVietnamDateInput } from '../lib/storedDate';
import QueryErrorState from '../components/QueryErrorState';
import DepartmentConfirmation from '../components/DepartmentConfirmation';
import AttachmentLink from '../components/AttachmentLink';
import { CONTRACT_THRESHOLD, getCommercialStage, prepareCommercialSubmission, requiresProcurementContract } from '../lib/procurementCommercial';

const procFormSchema = z.object({
  title: z.string().min(1, 'Vui lòng nhập tiêu đề phiếu đề nghị'),
  requesterName: z.string().min(1, 'Vui lòng nhập tên người yêu cầu'),
  reason: z.string().min(1, 'Vui lòng nhập lý do đề nghị mua sắm'),
});

type ProcFormData = z.infer<typeof procFormSchema>;

interface CreateProcurementPayload {
  title: string;
  reason: string;
  requesterName: string;
  items: ProcurementItem[];
  procurementType: 'Định kỳ' | 'Đột xuất';
  targetYear: number;
  attachment: string;
  lateReason?: string;
}

interface ProcurementWorkflowPayload {
  status: Procurement['status'];
  hcthOpinion?: string;
  rejectionReason?: string;
}

interface CommercialPayload {
  expectedRevision: number;
  quotations?: Quotation[];
  selectedSupplier: string;
  contractNumber?: string;
  contractAttachment?: string;
}

type ProcurementAction =
  | { id: string; action?: 'status'; data: ProcurementWorkflowPayload }
  | { id: string; action: 'commercial'; data: CommercialPayload }
  | { id: string; action: 'contract-decision'; data: { expectedRevision: number; decision: 'APPROVE' | 'RETURN'; reason?: string } };

interface ReviseProcurementPayload {
  title: string;
  reason: string;
  requesterName: string;
  items: ProcurementItem[];
  attachment: string;
}

interface ProcurementImportPayload {
  giverName: string;
  giverPosition: string;
  receiverName: string;
  receiverPosition: string;
  supplier: string;
  supplierPhone: string;
  technicalCondition: string;
  testResult: 'Đạt';
  accessories?: string;
  warrantyMonths?: number;
  warrantyUntil?: string;
  usageGuidanceConfirmed: true;
  receiverCommitmentConfirmed: true;
  acceptanceNote: string;
  handoverDate: string;
  handoverAttachment: string;
  itemAcceptances: NonNullable<ProcurementHandover['itemAcceptances']>;
}

interface CreateProcurementPlanPayload {
  title: string;
  period: string;
  planType: 'Định kỳ' | 'Đột xuất';
  targetYear: number;
  sourceProcurements: string[];
  note?: string;
  budgetSource: string;
  reviewBasis: string;
}

interface EditProcurementPlanPayload {
  title: string;
  period: string;
  sourceProcurements: string[];
  note?: string;
  budgetSource: string;
  reviewBasis: string;
}

interface ProcurementNoticeExtensionPayload {
  type: 'REQUEST' | 'PLAN';
  deadline: string;
  reason: string;
  attachment: string;
}

interface OutletCtx {
  user: AuthUser;
}

export default function ProcurementRequest() {
  const { user } = useOutletContext<OutletCtx>();
  const isHcth = isHcthRole(user.role);
  const canApprove = canApproveScope(user, 'PROCUREMENT');
  const canReadPlans = isHcth || canApprove;
  const [isModalOpen, setIsModalOpen] = useState(false);
  const printRef = useRef(null);
  const planPrintRef = useRef(null);
  const handoverPrintRef = useRef(null);
  const [selectedProc, setSelectedProc] = useState<Procurement | null>(null);
  const [selectedPlan, setSelectedPlan] = useState<ProcurementPlan | null>(null);
  const [planningProc, setPlanningProc] = useState<Procurement | null>(null);
  const [rejectingProcurement, setRejectingProcurement] = useState<Procurement | null>(null);
  const [procurementRejectionReason, setProcurementRejectionReason] = useState('');
  const [procurementRejectionError, setProcurementRejectionError] = useState('');
  const [revisingProcurement, setRevisingProcurement] = useState<Procurement | null>(null);
  const [handoverProc, setHandoverProc] = useState<Procurement | null>(null);
  const [handoverDraft, setHandoverDraft] = useState<ProcurementHandover | null>(null);
  const [printedHandover, setPrintedHandover] = useState<{ procurement: Procurement; handover: ProcurementHandover } | null>(null);
  const [handoverErrors, setHandoverErrors] = useState<string[]>([]);
  const [handoverUploading, setHandoverUploading] = useState(false);
  const [hcthOpinion, setHcthOpinion] = useState('');
  const [selectedSupplier, setSelectedSupplier] = useState('');
  const [contractNumber, setContractNumber] = useState('');
  const [contractAttachment, setContractAttachment] = useState('');
  const [quotations, setQuotations] = useState<Quotation[]>([
    { supplier: '', price: 0, attachment: '' },
    { supplier: '', price: 0, attachment: '' },
    { supplier: '', price: 0, attachment: '' },
  ]);
  const [planningErrors, setPlanningErrors] = useState<string[]>([]);
  const planningNeedsContract = planningProc && requiresProcurementContract(planningProc.estimatedCost, selectedSupplier, quotations);
  const [planningUploadCount, setPlanningUploadCount] = useState(0);
  const [currentYear] = useState(() => new Date().getFullYear());
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [procurementType, setProcurementType] = useState<'Định kỳ' | 'Đột xuất'>('Đột xuất');
  const [targetYear, setTargetYear] = useState(currentYear);
  const [planTitle, setPlanTitle] = useState('Kế hoạch mua sắm thiết bị');
  const [planPeriod, setPlanPeriod] = useState(`${new Date().getFullYear()}`);
  const [planType, setPlanType] = useState<'Định kỳ' | 'Đột xuất'>('Định kỳ');
  const [planTargetYear, setPlanTargetYear] = useState(currentYear);
  const [planNote, setPlanNote] = useState('');
  const [planBudgetSource, setPlanBudgetSource] = useState('Nguồn kinh phí sản xuất kinh doanh');
  const [planReviewBasis, setPlanReviewBasis] = useState('Hiện trạng thiết bị, kết quả kiểm kê/thanh lý, nhu cầu sử dụng và khả năng cân đối kinh phí.');
  const [rejectingPlan, setRejectingPlan] = useState<ProcurementPlan | null>(null);
  const [planRejectionReason, setPlanRejectionReason] = useState('');
  const [editingProcurementPlan, setEditingProcurementPlan] = useState<ProcurementPlan | null>(null);
  const [editPlanTitle, setEditPlanTitle] = useState('');
  const [editPlanPeriod, setEditPlanPeriod] = useState('');
  const [editPlanBudgetSource, setEditPlanBudgetSource] = useState('');
  const [editPlanReviewBasis, setEditPlanReviewBasis] = useState('');
  const [editPlanNote, setEditPlanNote] = useState('');
  const [editPlanSourceIds, setEditPlanSourceIds] = useState<string[]>([]);
  const [editPlanErrors, setEditPlanErrors] = useState<string[]>([]);
  const [latePlan, setLatePlan] = useState<ProcurementPlan | null>(null);
  const [planLateReason, setPlanLateReason] = useState('');
  const [annualLateReason, setAnnualLateReason] = useState('');
  const [showNoticeModal, setShowNoticeModal] = useState(false);
  const [editingNoticeId, setEditingNoticeId] = useState<string | null>(null);
  const [noticeTitle, setNoticeTitle] = useState(`Thông báo đăng ký nhu cầu mua sắm năm ${currentYear}`);
  const [noticeContent, setNoticeContent] = useState('Các phòng/đơn vị rà soát hiện trạng và gửi BM.HCTH.05.01 trước ngày 30/01.');
  const [noticeAttachment, setNoticeAttachment] = useState('');
  const [noticeIssueDate, setNoticeIssueDate] = useState(() => formatVietnamDateInput());
  const [noticeLateReason, setNoticeLateReason] = useState('');
  const [noticeUploading, setNoticeUploading] = useState(false);
  const [extensionNotice, setExtensionNotice] = useState<ProcurementNotice | null>(null);
  const [extensionType, setExtensionType] = useState<'REQUEST' | 'PLAN'>('REQUEST');
  const [extensionDeadline, setExtensionDeadline] = useState('');
  const [extensionReason, setExtensionReason] = useState('');
  const [extensionAttachment, setExtensionAttachment] = useState('');
  const [extensionErrors, setExtensionErrors] = useState<string[]>([]);
  const queryClient = useQueryClient();

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  // Form state (react-hook-form + zod)
  const { register, handleSubmit: handleFormSubmit, reset: resetForm, formState: { errors, isSubmitting: formSubmitting } } = useForm<ProcFormData>({
    resolver: zodResolver(procFormSchema),
    defaultValues: { title: '', requesterName: '', reason: '' }
  });
  const [formItems, setFormItems] = useState<ProcurementItem[]>([{ name: '', unit: 'Cái', quantity: 1, specs: '', estimatedPrice: 0 }]);
  const [formAttachment, setFormAttachment] = useState('');
  const [isUploading, setIsUploading] = useState(false);


  const handlePrint = useReactToPrint({
    contentRef: printRef,
    documentTitle: 'Phieu_De_Nghi_Mua_Sam',
  });

  const handlePrintPlan = useReactToPrint({
    contentRef: planPrintRef,
    documentTitle: 'Ke_Hoach_Mua_Sam',
  });

  const handlePrintHandover = useReactToPrint({
    contentRef: handoverPrintRef,
    documentTitle: 'Bien_Ban_Nghiem_Thu_Ban_Giao_BM_05_03',
  });

  const procurementQuery = useQuery({
    queryKey: ['procurements'],
    queryFn: () => api.get<Procurement[]>('/api/procurements')
  });
  const { data: procurements = [], isLoading } = procurementQuery;

  const noticeQuery = useQuery({
    queryKey: ['procurement-notices'],
    queryFn: () => api.get<ProcurementNotice[]>('/api/procurement-notices'),
  });
  const { data: procurementNotices = [] } = noticeQuery;

  const planQuery = useQuery({
    queryKey: ['procurement-plans'],
    queryFn: () => api.get<ProcurementPlan[]>('/api/procurement-plans'),
    enabled: canReadPlans,
  });
  const procurementPlans = canReadPlans ? planQuery.data ?? [] : [];

  const addItemRow = () => {
    setFormItems([...formItems, { name: '', unit: 'Cái', quantity: 1, specs: '', estimatedPrice: 0 }]);
  };

  const updateItem = <K extends keyof ProcurementItem>(index: number, field: K, value: ProcurementItem[K]) => {
    const updated = [...formItems];
    updated[index] = { ...updated[index], [field]: value };
    setFormItems(updated);
  };

  const totalCost = formItems.reduce((sum, item) => sum + (item.quantity * item.estimatedPrice), 0);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsUploading(true);
    const formData = new FormData();
    formData.append('file', file);
    try {
      const res = await api.upload<UploadResponse>('/api/upload', formData);
      setFormAttachment(res.url);
      toast.success('Tải tài liệu lên thành công');
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, 'Lỗi tải tài liệu'));
    }
    setIsUploading(false);
  };

  const uploadWorkflowFile = async (file: File): Promise<string> => {
    const formData = new FormData();
    formData.append('file', file);
    const res = await api.upload<UploadResponse>('/api/upload', formData);
    return res.url;
  };

  const addMutation = useMutation({
    mutationFn: (newProc: CreateProcurementPayload) => api.post<Procurement, CreateProcurementPayload>('/api/procurements', newProc),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['procurements'] });
      setIsModalOpen(false);
      resetForm();
      setFormAttachment('');
      setFormItems([{ name: '', unit: 'Cái', quantity: 1, specs: '', estimatedPrice: 0 }]);
      setProcurementType('Đột xuất');
      setTargetYear(currentYear);
      setAnnualLateReason('');
      toast.success('Đã gửi phiếu đề nghị mua sắm thành công!');
    },
    onError: () => toast.error('Lỗi gửi phiếu.')
  });

  const reviseMutation = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: ReviseProcurementPayload }) => (
      api.patch<Procurement, ReviseProcurementPayload>(`/api/procurements/${id}/revise`, payload)
    ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['procurements'] });
      setIsModalOpen(false);
      setRevisingProcurement(null);
      resetForm();
      setFormAttachment('');
      setFormItems([{ name: '', unit: 'Cái', quantity: 1, specs: '', estimatedPrice: 0 }]);
      toast.success('Đã điều chỉnh và gửi lại phiếu cho HCTH thẩm định.');
    },
    onError: (error: unknown) => toast.error(getErrorMessage(error, 'Không thể gửi lại phiếu.')),
  });

  const onSubmitProc = (data: ProcFormData) => {
    const validItems = formItems
      .filter(i => i.name)
      .map((item) => ({ ...item, unit: item.unit || 'Cái', specs: item.specs || '' }));
    if (validItems.length === 0) return toast.error('Vui lòng nhập ít nhất 1 mặt hàng cần mua');
    if (validItems.some((item) => item.quantity <= 0 || item.estimatedPrice < 0)) {
      return toast.error('Số lượng phải lớn hơn 0 và đơn giá không được âm.');
    }
    const normalizedYear = normalizeProcurementYear(targetYear);
    const annualNotice = procurementNotices.find((notice) => notice.targetYear === normalizedYear && notice.status === 'Đã ban hành');
    const requestDeadline = annualNotice
      ? new Date(annualNotice.requestExtension?.deadline || annualNotice.requestDeadline)
      : getAnnualProcurementDeadlines(normalizedYear).requestDeadline;
    if (procurementType === 'Định kỳ' && nowMs > requestDeadline.getTime()) {
      if (!isHcth) return toast.error(`Đã quá hạn gửi BM.05.01 (${formatStoredDate(requestDeadline.toISOString())}). Liên hệ HCTH để xử lý.`);
      if (!annualLateReason.trim()) return toast.error('Nhập lý do gửi phiếu định kỳ muộn hạn.');
    }
    const commonPayload = {
      title: data.title,
      requesterName: data.requesterName,
      reason: data.reason,
      items: validItems,
      attachment: formAttachment,
    } satisfies ReviseProcurementPayload;
    if (revisingProcurement) {
      reviseMutation.mutate({ id: revisingProcurement._id, payload: commonPayload });
      return;
    }
    addMutation.mutate({
      ...commonPayload,
      procurementType,
      targetYear: normalizedYear,
      lateReason: procurementType === 'Định kỳ' && nowMs > requestDeadline.getTime() ? annualLateReason.trim() : undefined,
    } satisfies CreateProcurementPayload);
  };

  const updateStatusMutation = useMutation({
    mutationFn: (operation: ProcurementAction) => {
      const path = `/api/procurements/${operation.id}`;
      if (operation.action === 'commercial' || operation.action === 'contract-decision') {
        return api.post<Procurement, typeof operation.data>(`${path}/${operation.action}`, operation.data);
      }
      return api.put<Procurement, ProcurementWorkflowPayload>(path, operation.data);
    },
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: ['procurements'] });
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
      setPlanningProc(null);
      setRejectingProcurement(null);
      setProcurementRejectionReason('');
      setProcurementRejectionError('');
      if (variables.action === 'commercial') toast.success('Đã ghi nhận hồ sơ lựa chọn nhà cung cấp.');
      else if (variables.action === 'contract-decision') toast.success(variables.data.decision === 'APPROVE' ? 'Đã duyệt hợp đồng.' : 'Đã trả lại hợp đồng cho HCTH.');
      else toast.success(`Đã cập nhật trạng thái → ${variables.data.status}`);
    },
    onError: (error: unknown) => toast.error(getErrorMessage(error, 'Lỗi cập nhật.')),
  });

  const handleUpdateStatus = async (proc: Procurement, newStatus: Procurement['status']) => {
    updateStatusMutation.mutate({ id: proc._id, data: { status: newStatus } });
  };

  const submitProcurementRejection = () => {
    if (!rejectingProcurement) return;
    const reason = procurementRejectionReason.trim();
    if (!reason) {
      setProcurementRejectionError('Nhập lý do và yêu cầu điều chỉnh.');
      return;
    }
    setProcurementRejectionError('');
    if (getCommercialStage(rejectingProcurement) === 'pending') {
      updateStatusMutation.mutate({
        id: rejectingProcurement._id, action: 'contract-decision',
        data: { decision: 'RETURN', reason, expectedRevision: rejectingProcurement.commercialRevision! },
      });
      return;
    }
    updateStatusMutation.mutate({
      id: rejectingProcurement._id,
      data: { status: 'Từ chối', rejectionReason: reason },
    });
  };

  const closeProcurementForm = () => {
    setIsModalOpen(false);
    setRevisingProcurement(null);
    resetForm();
    setFormAttachment('');
    setFormItems([{ name: '', unit: 'Cái', quantity: 1, specs: '', estimatedPrice: 0 }]);
    setProcurementType('Đột xuất');
    setTargetYear(currentYear);
    setAnnualLateReason('');
  };

  const openCreateProcurement = () => {
    closeProcurementForm();
    setIsModalOpen(true);
  };

  const openReviseProcurement = (procurement: Procurement) => {
    setRevisingProcurement(procurement);
    resetForm({
      title: procurement.title,
      requesterName: procurement.requesterName || '',
      reason: procurement.reason,
    });
    setFormItems(procurement.items.map((item) => ({
      name: item.name,
      unit: item.unit || 'Cái',
      quantity: item.quantity,
      specs: item.specs || '',
      estimatedPrice: item.estimatedPrice,
    })));
    setFormAttachment(procurement.attachment || '');
    setProcurementType('Đột xuất');
    setTargetYear(procurement.targetYear || currentYear);
    setAnnualLateReason('');
    setIsModalOpen(true);
  };

  const createPlanMutation = useMutation({
    mutationFn: (payload: CreateProcurementPlanPayload) => api.post<ProcurementPlan, CreateProcurementPlanPayload>('/api/procurement-plans', payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['procurement-plans'] });
      toast.success('Đã lập kế hoạch mua sắm BM.05.02');
    },
    onError: (err: unknown) => toast.error(getErrorMessage(err, 'Lỗi lập kế hoạch mua sắm.'))
  });

  const editPlanMutation = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: EditProcurementPlanPayload }) => api.patch<ProcurementPlan, EditProcurementPlanPayload>(`/api/procurement-plans/${id}`, payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['procurement-plans'] });
      queryClient.invalidateQueries({ queryKey: ['procurements'] });
      setEditingProcurementPlan(null);
      setEditPlanErrors([]);
      toast.success('Đã lưu nội dung điều chỉnh; kế hoạch trở lại trạng thái Đang lập');
    },
    onError: (err: unknown) => toast.error(getErrorMessage(err, 'Lỗi điều chỉnh kế hoạch mua sắm.')),
  });

  const createNoticeMutation = useMutation({
    mutationFn: (payload: { targetYear: number; title: string; content: string; attachment: string }) => api.post<ProcurementNotice, typeof payload>('/api/procurement-notices', payload),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['procurement-notices'] }); setShowNoticeModal(false); toast.success('Đã lưu dự thảo thông báo'); },
    onError: (error: unknown) => toast.error(getErrorMessage(error, 'Lỗi lưu thông báo')),
  });

  const editNoticeMutation = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: { title: string; content: string; attachment: string } }) => api.patch<ProcurementNotice, typeof payload>(`/api/procurement-notices/${id}`, payload),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['procurement-notices'] }); setShowNoticeModal(false); setEditingNoticeId(null); toast.success('Đã cập nhật dự thảo thông báo'); },
    onError: (error: unknown) => toast.error(getErrorMessage(error, 'Lỗi cập nhật dự thảo thông báo')),
  });

  const extendNoticeMutation = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: ProcurementNoticeExtensionPayload }) => api.patch<ProcurementNotice, ProcurementNoticeExtensionPayload>(`/api/procurement-notices/${id}/extension`, payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['procurement-notices'] });
      setExtensionNotice(null);
      setExtensionErrors([]);
      toast.success('Đã ghi nhận gia hạn chính thức');
    },
    onError: (error: unknown) => toast.error(getErrorMessage(error, 'Lỗi gia hạn thời hạn')),
  });

  const issueNoticeMutation = useMutation({
    mutationFn: ({ id, issueDate, lateReason }: { id: string; issueDate: string; lateReason?: string }) => api.put<ProcurementNotice, { issueDate: string; lateReason?: string }>(`/api/procurement-notices/${id}/issue`, { issueDate, lateReason }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['procurement-notices'] }); setNoticeLateReason(''); toast.success('Đã ban hành thông báo nhu cầu'); },
    onError: (error: unknown) => toast.error(getErrorMessage(error, 'Lỗi ban hành thông báo')),
  });

  const planStatusMutation = useMutation({
    mutationFn: ({ id, status, rejectionReason, lateReason }: { id: string; status: ProcurementPlan['status']; rejectionReason?: string; lateReason?: string }) => api.put<ProcurementPlan, { status: ProcurementPlan['status']; rejectionReason?: string; lateReason?: string }>(`/api/procurement-plans/${id}`, { status, rejectionReason, lateReason }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['procurement-plans'] });
      queryClient.invalidateQueries({ queryKey: ['procurements'] });
      setRejectingPlan(null);
      setPlanRejectionReason('');
      setLatePlan(null);
      setPlanLateReason('');
      toast.success('Đã cập nhật kế hoạch mua sắm');
    },
    onError: (err: unknown) => toast.error(getErrorMessage(err, 'Lỗi cập nhật kế hoạch mua sắm.'))
  });

  const openEditProcurementPlan = (plan: ProcurementPlan) => {
    setEditingProcurementPlan(plan);
    setEditPlanTitle(plan.title);
    setEditPlanPeriod(plan.period);
    setEditPlanBudgetSource(plan.budgetSource || '');
    setEditPlanReviewBasis(plan.reviewBasis || '');
    setEditPlanNote(plan.note || '');
    setEditPlanSourceIds(plan.sourceProcurements.map(String));
    setEditPlanErrors([]);
  };

  const getEditablePlanSources = (plan: ProcurementPlan) => procurements.filter((procurement) => {
    if (procurement.status !== 'Đã lập kế hoạch') return false;
    if (procurement.procurementPlanId && String(procurement.procurementPlanId) !== plan._id) return false;
    if (procurement.procurementType !== plan.planType) return false;
    return !isAnnualProcurement(plan.planType) || (procurement.targetYear || currentYear) === (plan.targetYear || currentYear);
  });

  const submitEditProcurementPlan = () => {
    if (!editingProcurementPlan) return;
    const validation: string[] = [];
    if (!editPlanTitle.trim()) validation.push('Nhập tên kế hoạch.');
    if (!editPlanPeriod.trim()) validation.push('Nhập kỳ kế hoạch.');
    if (!editPlanBudgetSource.trim()) validation.push('Nhập nguồn kinh phí.');
    if (!editPlanReviewBasis.trim()) validation.push('Nhập căn cứ rà soát.');
    if (editPlanSourceIds.length === 0) validation.push('Chọn ít nhất một phiếu đề nghị nguồn.');
    setEditPlanErrors(validation);
    if (validation.length > 0) return;
    editPlanMutation.mutate({
      id: editingProcurementPlan._id,
      payload: {
        title: editPlanTitle.trim(),
        period: editPlanPeriod.trim(),
        sourceProcurements: editPlanSourceIds,
        budgetSource: editPlanBudgetSource.trim(),
        reviewBasis: editPlanReviewBasis.trim(),
        note: editPlanNote.trim() || undefined,
      },
    });
  };

  const openCreateNotice = () => {
    setEditingNoticeId(null);
    setNoticeTitle(`Thông báo đăng ký nhu cầu mua sắm năm ${currentYear}`);
    setNoticeContent('Các phòng/đơn vị rà soát hiện trạng và gửi BM.HCTH.05.01 trước ngày 30/01.');
    setNoticeAttachment('');
    setShowNoticeModal(true);
  };

  const openEditNotice = (notice: ProcurementNotice) => {
    setEditingNoticeId(notice._id);
    setNoticeTitle(notice.title);
    setNoticeContent(notice.content);
    setNoticeAttachment(notice.attachment);
    setShowNoticeModal(true);
  };

  const openNoticeExtension = (notice: ProcurementNotice, type: 'REQUEST' | 'PLAN') => {
    setExtensionNotice(notice);
    setExtensionType(type);
    setExtensionDeadline('');
    setExtensionReason('');
    setExtensionAttachment('');
    setExtensionErrors([]);
  };

  const submitNoticeExtension = () => {
    if (!extensionNotice) return;
    const validation: string[] = [];
    if (!extensionDeadline) validation.push('Chọn thời hạn gia hạn mới.');
    if (!extensionReason.trim()) validation.push('Nhập lý do gia hạn.');
    if (!extensionAttachment) validation.push('Tải văn bản gia hạn đã ký.');
    const newDeadline = extensionDeadline ? new Date(`${extensionDeadline}T16:59:59.999Z`) : null;
    const currentDeadlineValue = extensionType === 'REQUEST'
      ? extensionNotice.requestExtension?.deadline || extensionNotice.requestDeadline
      : extensionNotice.planExtension?.deadline || extensionNotice.planDeadline;
    if (newDeadline && newDeadline.getTime() <= new Date(currentDeadlineValue).getTime()) validation.push('Hạn mới phải sau hạn đang có hiệu lực.');
    if (newDeadline && newDeadline.getTime() <= nowMs) validation.push('Hạn mới phải ở tương lai.');
    setExtensionErrors(validation);
    if (validation.length > 0 || !newDeadline) return;
    extendNoticeMutation.mutate({
      id: extensionNotice._id,
      payload: { type: extensionType, deadline: newDeadline.toISOString(), reason: extensionReason.trim(), attachment: extensionAttachment },
    });
  };

  const openPlanning = (proc: Procurement) => {
    setPlanningProc(proc);
    setHcthOpinion(proc.hcthOpinion || '');
    setSelectedSupplier(proc.selectedSupplier || '');
    setContractNumber(proc.contractNumber || '');
    setContractAttachment(proc.contractAttachment || '');
    setPlanningErrors([]);
    setPlanningUploadCount(0);
    const rows = [...(proc.quotations || [])];
    while (rows.length < 3) rows.push({ supplier: '', price: 0, attachment: '' });
    setQuotations(rows);
  };

  const submitPlanning = () => {
    if (!planningProc) return;
    if (planningUploadCount > 0) {
      setPlanningErrors(['Chờ tất cả tệp báo giá/hợp đồng tải xong trước khi lưu.']);
      return;
    }
    if (planningProc.status === 'Chờ duyệt') {
      if (!hcthOpinion.trim()) {
        setPlanningErrors(['Nhập ý kiến HCTH và kết quả rà soát.']);
        return;
      }
      updateStatusMutation.mutate({
        id: planningProc._id,
        data: { status: 'Đã lập kế hoạch', hcthOpinion: hcthOpinion.trim() },
      });
      return;
    }
    const { errors, data } = prepareCommercialSubmission(planningProc, { selectedSupplier, quotations, contractNumber, contractAttachment });
    setPlanningErrors(errors);
    if (errors.length > 0) return;
    updateStatusMutation.mutate({
      id: planningProc._id,
      action: 'commercial',
      data,
    });
  };

  const importMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: ProcurementImportPayload }) =>
      api.post<{ message: string }, ProcurementImportPayload>(`/api/procurements/${id}/import`, data),
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({ queryKey: ['procurements'] });
      queryClient.invalidateQueries({ queryKey: ['equipments'] });
      queryClient.invalidateQueries({ queryKey: ['inventory-condition-drafts', 2026] });
      if (handoverProc) {
        setPrintedHandover({ procurement: handoverProc, handover: variables.data });
        setTimeout(() => handlePrintHandover(), 150);
      }
      setHandoverProc(null);
      setHandoverDraft(null);
      setHandoverErrors([]);
      toast.success(data.message || 'Đã nhập kho thành công!');
    },
    onError: (err: unknown) => toast.error(getErrorMessage(err, 'Lỗi khi nhập kho.'))
  });

  const openHandover = (proc: Procurement) => {
    setHandoverProc(proc);
    setHandoverErrors([]);
    setHandoverDraft({
      giverName: user.fullName,
      giverPosition: 'Cán bộ Phòng HCTH',
      receiverName: proc.requesterName || '',
      receiverPosition: '',
      supplier: proc.selectedSupplier || '',
      supplierPhone: '',
      technicalCondition: 'Mới 100%, nguyên vẹn, đúng thông số',
      testResult: 'Đạt',
      accessories: '',
      warrantyMonths: 12,
      warrantyUntil: '',
      usageGuidanceConfirmed: false,
      receiverCommitmentConfirmed: false,
      acceptanceNote: 'Thiết bị đã được kiểm tra đủ số lượng, đúng chủng loại và vận hành bình thường.',
      handoverDate: formatVietnamDateInput(),
      handoverAttachment: '',
      itemAcceptances: proc.items.map((item) => ({
        itemId: item._id || '',
        acceptedQuantity: item.quantity,
        condition: 'Mới, nguyên vẹn, đúng thông số',
        serialNumbers: [],
      })),
    });
  };

  const submitHandover = () => {
    if (!handoverProc || !handoverDraft) return;
    const requiredText: Array<[keyof ProcurementHandover, string]> = [
      ['giverName', 'Nhập họ tên bên giao.'],
      ['giverPosition', 'Nhập chức vụ bên giao.'],
      ['receiverName', 'Nhập họ tên bên nhận.'],
      ['receiverPosition', 'Nhập chức vụ bên nhận.'],
      ['supplier', 'Nhập nhà cung cấp.'],
      ['supplierPhone', 'Nhập số điện thoại nhà cung cấp/bảo hành.'],
      ['technicalCondition', 'Ghi tình trạng kỹ thuật.'],
      ['acceptanceNote', 'Ghi kết luận nghiệm thu.'],
      ['handoverDate', 'Chọn ngày bàn giao.'],
      ['handoverAttachment', 'Tải biên bản BM.05.03 đã ký.'],
    ];
    const errors = requiredText.filter(([key]) => !String(handoverDraft[key] || '').trim()).map(([, message]) => message);
    if (!handoverDraft.warrantyMonths && !handoverDraft.warrantyUntil) errors.push('Nhập số tháng hoặc ngày kết thúc bảo hành.');
    if (!handoverDraft.usageGuidanceConfirmed) errors.push('Xác nhận đã hướng dẫn vận hành.');
    if (!handoverDraft.receiverCommitmentConfirmed) errors.push('Xác nhận bên nhận đã đồng ý cam kết sử dụng.');
    const itemAcceptances = (handoverDraft.itemAcceptances || []).map(item => ({
      ...item, serialNumbers: (item.serialNumbers || []).map(value => value.trim()).filter(Boolean),
    }));
    if (itemAcceptances.some((item, index) => !item.itemId || item.acceptedQuantity !== handoverProc.items[index]?.quantity || !item.condition.trim())) {
      errors.push('Mỗi hạng mục phải có đủ mã dòng, số lượng nghiệm thu và tình trạng.');
    }
    if (itemAcceptances.some(item => item.serialNumbers.length && item.serialNumbers.length !== item.acceptedQuantity)) {
      errors.push('Khi có serial, nhập đủ một serial cho mỗi chiếc trong hạng mục.');
    }
    setHandoverErrors(errors);
    if (errors.length > 0) return;
    importMutation.mutate({
      id: handoverProc._id,
      data: {
        giverName: handoverDraft.giverName!,
        giverPosition: handoverDraft.giverPosition!,
        receiverName: handoverDraft.receiverName!,
        receiverPosition: handoverDraft.receiverPosition!,
        supplier: handoverDraft.supplier!,
        supplierPhone: handoverDraft.supplierPhone!,
        technicalCondition: handoverDraft.technicalCondition!,
        testResult: 'Đạt',
        accessories: handoverDraft.accessories,
        warrantyMonths: handoverDraft.warrantyMonths,
        warrantyUntil: handoverDraft.warrantyUntil ? new Date(handoverDraft.warrantyUntil).toISOString() : undefined,
        usageGuidanceConfirmed: true,
        receiverCommitmentConfirmed: true,
        acceptanceNote: handoverDraft.acceptanceNote!,
        handoverDate: new Date(handoverDraft.handoverDate!).toISOString(),
        handoverAttachment: handoverDraft.handoverAttachment!,
        itemAcceptances,
      },
    });
  };

  const formatCurrency = (n: number) => n.toLocaleString('vi-VN');
  const formatDate = (d: string) => formatStoredDate(d, '');
  const formatDateObj = (d: Date) => formatStoredDate(d.toISOString());
  const submitPlanForApproval = (plan: ProcurementPlan) => {
    if (!isAnnualProcurement(plan.planType)) {
      planStatusMutation.mutate({ id: plan._id, status: 'Chờ duyệt' });
      return;
    }
    const year = plan.targetYear || currentYear;
    const notice = procurementNotices.find((item) => item.targetYear === year && item.status === 'Đã ban hành');
    const deadline = notice ? new Date(notice.planExtension?.deadline || notice.planDeadline) : getAnnualProcurementDeadlines(year).planDeadline;
    if (nowMs > deadline.getTime()) {
      setLatePlan(plan);
      setPlanLateReason('');
      return;
    }
    planStatusMutation.mutate({ id: plan._id, status: 'Chờ duyệt' });
  };
  const annualDeadlines = getAnnualProcurementDeadlines(currentYear);
  const currentNotice = procurementNotices.find((notice) => notice.targetYear === currentYear);
  const issuedNotice = currentNotice?.status === 'Đã ban hành' ? currentNotice : undefined;
  const effectiveNoticeDeadline = issuedNotice ? new Date(issuedNotice.noticeDeadline) : annualDeadlines.noticeDeadline;
  const effectiveRequestDeadline = issuedNotice ? new Date(issuedNotice.requestExtension?.deadline || issuedNotice.requestDeadline) : annualDeadlines.requestDeadline;
  const effectivePlanDeadline = issuedNotice ? new Date(issuedNotice.planExtension?.deadline || issuedNotice.planDeadline) : annualDeadlines.planDeadline;
  const annualRequests = procurements.filter((proc) => isAnnualProcurement(proc.procurementType) && (proc.targetYear || currentYear) === currentYear);
  const annualWaiting = annualRequests.filter((proc) => proc.status === 'Chờ duyệt').length;
  const annualPlanned = annualRequests.filter((proc) => proc.status === 'Đã lập kế hoạch').length;
  const annualPlans = procurementPlans.filter((plan) => isAnnualProcurement(plan.planType) && (plan.targetYear || currentYear) === currentYear);
  const annualApprovedPlans = annualPlans.filter((plan) => plan.status === 'TGĐ phê duyệt').length;
  const getDeadlineStyle = (date: Date, done: boolean) => {
    if (done) return 'border-emerald-200 bg-emerald-50 text-emerald-800';
    if (nowMs > date.getTime()) return 'border-red-200 bg-red-50 text-red-800';
    return 'border-blue-200 bg-blue-50 text-blue-800';
  };

  const getStatusStyle = (s: string) => {
    switch (s) {
      case 'Chờ duyệt': return 'bg-yellow-100 text-yellow-700';
      case 'Đã lập kế hoạch': return 'bg-cyan-100 text-cyan-700';
      case 'TGĐ phê duyệt': return 'bg-blue-100 text-blue-700';
      case 'Đang thực hiện': return 'bg-orange-100 text-orange-700';
      case 'Từ chối': return 'bg-red-100 text-red-700';
      case 'Hoàn tất': return 'bg-slate-100 text-slate-700';
      case 'Đã nhập kho': return 'bg-green-100 text-green-700';
      default: return 'bg-slate-100 text-slate-700';
    }
  };

  const exportToExcel = async () => {
    const dataToExport = procurements.map((proc) => ({
      'Mã Đề Nghị': proc._id.substring(proc._id.length - 6),
      'Tiêu đề': proc.title,
      'Đơn vị': proc.department,
      'Loại đề nghị': proc.procurementType || 'Đột xuất',
      'Năm kế hoạch': proc.targetYear || '',
      'Hạn gửi định kỳ': proc.submissionDeadline ? formatDate(proc.submissionDeadline) : '',
      'Lý do': proc.reason,
      'Ngày đề nghị': formatDate(proc.requestedDate),
      'Trạng thái': proc.status,
      'Lý do từ chối': proc.rejectionReason || '',
      'Người từ chối': proc.rejectedBy || '',
      'Ngày từ chối': proc.rejectedDate ? formatDate(proc.rejectedDate) : '',
      'Dự toán (VNĐ)': proc.estimatedCost,
      'Số hạng mục': proc.items?.length || 0,
      'Hạng mục': (proc.items || []).map((item) => `${item.name} (${item.unit || 'Cái'} x${item.quantity})`).join('; '),
      'Đặc tính kỹ thuật': (proc.items || []).map((item) => item.specs || '').filter(Boolean).join('; ')
    }));

    await writeWorkbook(
      'De_Nghi_Mua_Sam',
      dataToExport,
      `Danh_sach_mua_sam_${formatVietnamDateInput()}.xlsx`,
      [15, 35, 25, 30, 15, 20, 20, 15]
    );
  };

  if (procurementQuery.isError || noticeQuery.isError || (canReadPlans && planQuery.isError)) {
    return (
      <QueryErrorState
        message="Không thể tải đủ phiếu, thông báo và kế hoạch mua sắm. Dữ liệu trống không được dùng thay cho lỗi tải."
        onRetry={() => {
          const retries: Promise<unknown>[] = [procurementQuery.refetch(), noticeQuery.refetch()];
          if (canReadPlans) retries.push(planQuery.refetch());
          void Promise.all(retries);
        }}
        isRetrying={procurementQuery.isFetching || noticeQuery.isFetching || planQuery.isFetching}
      />
    );
  }

  if (procurementQuery.isLoading || noticeQuery.isLoading || planQuery.isLoading) {
    return <div role="status" aria-live="polite" className="p-8 text-center text-muted-foreground">Đang tải đầy đủ phiếu, thông báo và kế hoạch mua sắm...</div>;
  }

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
            <h1 className="text-3xl font-bold tracking-tight">Đề nghị Mua sắm</h1>
            <p className="text-muted-foreground mt-1">Lập danh sách nhu cầu, tổng hợp kế hoạch mua sắm thiết bị.</p>
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <button
              onClick={exportToExcel}
              className="inline-flex items-center justify-center rounded-md text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring border border-input bg-background hover:bg-accent hover:text-accent-foreground h-10 px-4 py-2"
          >
            Xuất Excel
          </button>
          <button
              onClick={openCreateProcurement}
              className="inline-flex items-center justify-center rounded-md text-sm font-medium bg-purple-600 text-white hover:bg-purple-700 h-10 px-4 py-2 shadow-sm transition-colors"
          >
            <ShoppingCart className="mr-2 h-4 w-4" /> Tạo Phiếu Đề nghị
          </button>
        </div>
      </div>

      {user.role === 'DEPUTY_DIRECTOR' && !canApprove && (
        <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          Tài khoản Phó Tổng Giám đốc chưa có ủy quyền mua sắm còn hiệu lực, vì vậy các nút phê duyệt được ẩn.
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-3">
        <div className={`border rounded-lg p-4 ${getDeadlineStyle(effectiveNoticeDeadline, currentNotice?.status === 'Đã ban hành')}`}>
          <div className="flex items-center gap-2 text-sm font-semibold"><CalendarClock className="w-4 h-4" /> Thông báo nhu cầu</div>
          <p className="text-xs mt-1">Hạn {formatDateObj(effectiveNoticeDeadline)} • {currentNotice?.status || 'Chưa lập'}</p>
          {currentNotice?.issuedAt && <p className="text-xs mt-1">Đã ban hành {formatDate(currentNotice.documentIssueDate || currentNotice.issuedAt)} bởi {currentNotice.issuedBy}</p>}
          <AttachmentLink path={currentNotice?.attachment} label="Thông báo" className="mt-1 inline-flex min-h-11 items-center gap-1 rounded-md px-2 text-xs font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-60" />
          {isHcth && !currentNotice && <button onClick={openCreateNotice} disabled={createNoticeMutation.isPending || editNoticeMutation.isPending || issueNoticeMutation.isPending || extendNoticeMutation.isPending} className="mt-2 text-xs font-medium underline disabled:cursor-not-allowed disabled:opacity-50">Lập thông báo</button>}
          {isHcth && currentNotice?.status === 'Nháp' && <div className="mt-2 space-y-2"><button onClick={() => openEditNotice(currentNotice)} disabled={createNoticeMutation.isPending || editNoticeMutation.isPending || issueNoticeMutation.isPending} className="text-xs font-medium underline disabled:cursor-not-allowed disabled:opacity-50">Sửa dự thảo</button><label htmlFor="notice-issue-date" className="block text-xs font-medium">Ngày ban hành</label><input id="notice-issue-date" type="date" value={noticeIssueDate} onChange={e => setNoticeIssueDate(e.target.value)} className="w-full border rounded px-2 py-1 text-xs" />{(nowMs > effectiveNoticeDeadline.getTime() || new Date(noticeIssueDate).getTime() > effectiveNoticeDeadline.getTime()) && <label className="block text-xs font-medium">Lý do ban hành muộn *<textarea value={noticeLateReason} onChange={e => setNoticeLateReason(e.target.value)} className="w-full border rounded px-2 py-1 text-xs mt-1" /></label>}<button onClick={() => { const late = nowMs > effectiveNoticeDeadline.getTime() || new Date(noticeIssueDate).getTime() > effectiveNoticeDeadline.getTime(); if (late && !noticeLateReason.trim()) return toast.error('Nhập lý do ban hành muộn.'); issueNoticeMutation.mutate({ id: currentNotice._id, issueDate: new Date(noticeIssueDate).toISOString(), lateReason: late ? noticeLateReason.trim() : undefined }); }} disabled={issueNoticeMutation.isPending || createNoticeMutation.isPending || editNoticeMutation.isPending} className="text-xs font-medium underline disabled:cursor-not-allowed disabled:opacity-50">{issueNoticeMutation.isPending ? 'Đang ban hành...' : 'Ban hành thông báo'}</button></div>}
          {isHcth && currentNotice?.status === 'Đã ban hành' && <div className="mt-2 flex flex-wrap gap-2"><button onClick={() => openNoticeExtension(currentNotice, 'REQUEST')} disabled={extendNoticeMutation.isPending} className="text-xs font-medium underline disabled:cursor-not-allowed disabled:opacity-50">Gia hạn nhận phiếu</button><button onClick={() => openNoticeExtension(currentNotice, 'PLAN')} disabled={extendNoticeMutation.isPending} className="text-xs font-medium underline disabled:cursor-not-allowed disabled:opacity-50">Gia hạn trình kế hoạch</button></div>}
        </div>
        <div className={`border rounded-lg p-4 ${getDeadlineStyle(effectiveRequestDeadline, annualRequests.length > 0 && annualWaiting === 0)}`}>
          <div className="text-sm font-semibold">ĐVSD gửi BM.05.01</div>
          <p className="text-xs mt-1">Hạn {formatDateObj(effectiveRequestDeadline)} • {annualRequests.length} phiếu năm {currentYear}</p>
          {currentNotice?.requestExtension && <p className="text-xs mt-1">Gia hạn: {currentNotice.requestExtension.reason}</p>}
          <AttachmentLink path={currentNotice?.requestExtension?.attachment} label="Văn bản gia hạn" className="mt-1 inline-flex min-h-11 items-center gap-1 rounded-md px-2 text-xs font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-60" />
        </div>
        <div className={`border rounded-lg p-4 ${getDeadlineStyle(effectivePlanDeadline, annualApprovedPlans > 0)}`}>
          <div className="text-sm font-semibold">HCTH trình BM.05.02</div>
          <p className="text-xs mt-1">Hạn {formatDateObj(effectivePlanDeadline)} • {annualPlanned} phiếu chờ tổng hợp</p>
          {currentNotice?.planExtension && <p className="text-xs mt-1">Gia hạn: {currentNotice.planExtension.reason}</p>}
          <AttachmentLink path={currentNotice?.planExtension?.attachment} label="Văn bản gia hạn" className="mt-1 inline-flex min-h-11 items-center gap-1 rounded-md px-2 text-xs font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-60" />
        </div>
        <div className="border rounded-lg p-4 bg-white">
          <div className="text-sm font-semibold text-slate-800">Kế hoạch năm {currentYear}</div>
          <p className="text-xs text-muted-foreground mt-1">{annualPlans.length} kế hoạch • {annualApprovedPlans} đã duyệt</p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
         {/* Procurement Tickets */}
         <div className="md:col-span-2 space-y-4">
            <h2 className="text-xl font-semibold">Danh sách Phiếu yêu cầu (BM.05.01)</h2>

            {isLoading ? (
              <div className="text-center text-muted-foreground p-8">Đang tải dữ liệu...</div>
            ) : procurements.length === 0 ? (
              <div className="text-center text-muted-foreground p-8 border rounded-xl bg-card">Chưa có phiếu đề nghị mua sắm nào. Hãy tạo phiếu mới!</div>
            ) : procurements.map((proc) => {
              const commercialStage = getCommercialStage(proc);
              return (
              <div key={proc._id} className="rounded-xl border bg-card p-5 space-y-4 hover:shadow-md transition-shadow cursor-pointer">
                <div className="flex justify-between items-start border-b pb-4">
                   <div>
                      <h3 className="font-bold text-lg text-purple-700">{proc.title}</h3>
                      <p className="text-sm text-muted-foreground mt-1">{proc.department}{proc.requesterName ? ` - ${proc.requesterName}` : ''} • {formatDate(proc.requestedDate)}</p>
                      <p className="text-xs text-muted-foreground mt-1">
                        {proc.procurementType || 'Đột xuất'}{proc.targetYear ? ` • Năm ${proc.targetYear}` : ''}
                        {proc.submissionDeadline ? ` • Hạn gửi ${formatDate(proc.submissionDeadline)}` : ''}
                      </p>
                   </div>
                   <span className={`text-xs font-semibold px-2.5 py-1 rounded-full ${getStatusStyle(proc.status)}`}>{proc.status}</span>
                </div>
                <div>
                   <p className="text-sm"><span className="font-medium">Lý do:</span> {proc.reason}</p>
                   <p className="text-sm mt-2"><span className="font-medium">Dự toán:</span> {formatCurrency(proc.estimatedCost)} VNĐ</p>
                </div>
                <DepartmentConfirmation key={proc.revisionCount ?? 0} record={proc} user={user} resource="procurements" />
                 {proc.rejectionReason && (
                   <div role={proc.status === 'Từ chối' ? 'alert' : 'status'} className={`rounded-md border p-3 text-sm ${proc.status === 'Từ chối' ? 'border-red-200 bg-red-50 text-red-800' : 'border-amber-200 bg-amber-50 text-amber-800'}`}>
                     <p className="font-semibold">{proc.status === 'Từ chối' ? 'Lý do từ chối' : 'Ý kiến từ chối gần nhất'}</p>
                     <p className="mt-1 whitespace-pre-wrap">{proc.rejectionReason}</p>
                     {(proc.rejectedBy || proc.rejectedDate) && <p className="mt-1 text-xs opacity-80">{proc.rejectedBy ? `Người từ chối: ${proc.rejectedBy}` : ''}{proc.rejectedDate ? ` • ${formatDate(proc.rejectedDate)}` : ''}</p>}
                   </div>
                 )}
                {proc.items && proc.items.length > 0 && (
                  <div className="text-xs text-muted-foreground">
                    {proc.items.map((item, i: number) => (
                      <span key={i} className="inline-block mr-2 bg-slate-50 border px-2 py-0.5 rounded">
                        {item.name} ({item.unit || 'Cái'} x{item.quantity}){item.specs ? ` - ${item.specs}` : ''}
                      </span>
                    ))}
                  </div>
                )}
                <div className="flex flex-wrap gap-1 rounded-md bg-slate-50 p-1">
                  <AttachmentLink path={proc.attachment} label="Phiếu đề nghị" className="inline-flex min-h-11 items-center gap-1 rounded-md px-2 text-xs font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-60" />
                  {(proc.quotations || []).map((quotation, index) => (
                    <AttachmentLink key={`${quotation.supplier}-${index}`} path={quotation.attachment} label={`Báo giá ${quotation.supplier} · ${formatCurrency(quotation.price)} đồng`} className="inline-flex min-h-11 items-center gap-1 rounded-md px-2 text-xs font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-60" />
                  ))}
                  {proc.selectedSupplier && <span className="inline-flex items-center px-2 text-xs">Nhà cung cấp: {proc.selectedSupplier}</span>}
                  {proc.contractNumber && <span className="inline-flex items-center px-2 text-xs">Số hợp đồng: {proc.contractNumber}</span>}
                  <AttachmentLink path={proc.contractAttachment} label="Hợp đồng" className="inline-flex min-h-11 items-center gap-1 rounded-md px-2 text-xs font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-60" />
                  <AttachmentLink path={proc.handover?.handoverAttachment} label="Biên bản bàn giao" className="inline-flex min-h-11 items-center gap-1 rounded-md px-2 text-xs font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-60" />
                </div>
                {proc.contractApprovedAt && <p className="text-sm">Hợp đồng đã được {proc.contractApprovedBy} duyệt ngày {formatDate(proc.contractApprovedAt)}. {proc.contractRetentionUntil && `Lưu đến ${formatDate(proc.contractRetentionUntil)}.`}</p>}
                {commercialStage === 'pending' && <p className="text-sm text-amber-800">Hợp đồng lần {proc.commercialRevision} đang chờ Tổng giám đốc duyệt.</p>}
                {proc.commercialRecordedDuringExecution && proc.commercialSubmittedAt && <p className="text-xs text-muted-foreground">HCTH bổ sung hồ sơ sau khi đã bắt đầu thực hiện, ngày {formatDate(proc.commercialSubmittedAt)}.</p>}
                {proc.legacyCommercial?.preservedAt && <details className="text-sm">
                  <summary className="cursor-pointer">Hồ sơ nhà cung cấp lưu từ phiên bản trước</summary>
                  <p>{proc.legacyCommercial.selectedSupplier} {proc.legacyCommercial.contractNumber}</p>
                  <AttachmentLink path={proc.legacyCommercial.contractAttachment} label="Hợp đồng đã lưu" />
                  {proc.legacyCommercial.quotations?.map((quote, index) => <AttachmentLink key={index} path={quote.attachment} label={`Báo giá đã lưu · ${quote.supplier}`} />)}
                </details>}
                {Boolean(proc.contractReturns?.length) && <details open={commercialStage === 'returned'} className="text-sm">
                  <summary className="cursor-pointer">Ý kiến trả lại hợp đồng</summary>
                  {proc.contractReturns?.map((entry) => <div key={entry.revision} className="mt-2">
                    <p>Lần {entry.revision} · {entry.returnedBy} · {formatDate(entry.returnedAt)} · {entry.reason}</p>
                    <AttachmentLink path={entry.contractAttachment} label={`Hợp đồng ${entry.contractNumber} đã trả lại`} />
                    {entry.quotations?.map((quote, index) => <AttachmentLink key={index} path={quote.attachment} label={`Báo giá lần ${entry.revision} · ${quote.supplier}`} />)}
                  </div>)}
                </details>}
                <div className="flex justify-between items-center gap-2 flex-wrap">
                  {/* Approval workflow buttons */}
                  <div className="flex gap-1.5 flex-wrap">
                    {isHcth && proc.status === 'Chờ duyệt' && (
                      <button onClick={() => openPlanning(proc)} disabled={updateStatusMutation.isPending || importMutation.isPending} className="text-xs font-medium bg-cyan-100 text-cyan-700 hover:bg-cyan-200 px-2.5 py-1.5 rounded-md transition-colors disabled:cursor-not-allowed disabled:opacity-50">
                        + Lập Kế hoạch
                      </button>
                    )}
                    {canApprove && proc.procurementType !== 'Định kỳ' && !proc.procurementPlanId && proc.status === 'Đã lập kế hoạch' && (
                      <>
                        <button onClick={() => handleUpdateStatus(proc, 'TGĐ phê duyệt')} disabled={updateStatusMutation.isPending} className="text-xs font-medium bg-blue-100 text-blue-700 hover:bg-blue-200 px-2.5 py-1.5 rounded-md transition-colors disabled:cursor-not-allowed disabled:opacity-50">
                          Phê duyệt nhu cầu
                        </button>
                        <button onClick={() => { setRejectingProcurement(proc); setProcurementRejectionReason(''); setProcurementRejectionError(''); }} disabled={updateStatusMutation.isPending} className="text-xs font-medium bg-red-100 text-red-700 hover:bg-red-200 px-2.5 py-1.5 rounded-md transition-colors disabled:cursor-not-allowed disabled:opacity-50">
                          ✕ Từ chối
                        </button>
                      </>
                    )}
                    {isHcth && (commercialStage === 'collect' || commercialStage === 'returned') && (
                      <button type="button" onClick={() => openPlanning(proc)} disabled={updateStatusMutation.isPending} className="min-h-11 rounded-md border px-3 py-1 text-sm font-medium">
                        {requiresProcurementContract(proc.estimatedCost, proc.selectedSupplier, proc.quotations) ? 'Chuẩn bị và trình hợp đồng' : 'Ghi nhận báo giá và nhà cung cấp'}
                      </button>
                    )}
                    {user.role === 'DIRECTOR' && commercialStage === 'pending' && <>
                      <button type="button" onClick={() => updateStatusMutation.mutate({ id: proc._id, action: 'contract-decision', data: { decision: 'APPROVE', expectedRevision: proc.commercialRevision! } })} disabled={updateStatusMutation.isPending} className="min-h-11 rounded-md bg-blue-100 px-3 text-sm font-medium text-blue-800">Duyệt hợp đồng</button>
                      <button type="button" onClick={() => { setRejectingProcurement(proc); setProcurementRejectionReason(''); setProcurementRejectionError(''); }} disabled={updateStatusMutation.isPending} className="min-h-11 rounded-md border px-3 text-sm font-medium">Trả lại hợp đồng</button>
                    </>}
                    {proc.status === 'Từ chối'
                      && proc.procurementType !== 'Định kỳ'
                      && !proc.procurementPlanId
                      && proc.department === user.department
                      && ['USER', 'MANAGER', 'HCTH'].includes(user.role) && (
                      <button onClick={() => openReviseProcurement(proc)} disabled={reviseMutation.isPending || updateStatusMutation.isPending} className="text-xs font-medium bg-amber-100 text-amber-800 hover:bg-amber-200 px-2.5 py-1.5 rounded-md transition-colors disabled:cursor-not-allowed disabled:opacity-50">
                        Điều chỉnh &amp; gửi lại
                      </button>
                    )}
                    {isHcth && commercialStage === 'ready' && proc.status === 'TGĐ phê duyệt' && (
                      <button onClick={() => handleUpdateStatus(proc, 'Đang thực hiện')} disabled={updateStatusMutation.isPending} className="text-xs font-medium bg-orange-100 text-orange-700 hover:bg-orange-200 px-2.5 py-1.5 rounded-md transition-colors disabled:cursor-not-allowed disabled:opacity-50">
                        → Tiến hành Mua sắm
                      </button>
                    )}
                    {isHcth && commercialStage === 'ready' && proc.status === 'Đang thực hiện' && (
                      <button onClick={() => handleUpdateStatus(proc, 'Hoàn tất')} disabled={updateStatusMutation.isPending} className="text-xs font-medium bg-slate-100 text-slate-700 hover:bg-slate-200 px-2.5 py-1.5 rounded-md transition-colors disabled:cursor-not-allowed disabled:opacity-50">
                        → Hoàn tất mua sắm
                      </button>
                    )}
                      {isHcth && commercialStage === 'ready' && proc.status === 'Hoàn tất' && (
                        <button onClick={() => openHandover(proc)} disabled={importMutation.isPending} className="inline-flex items-center text-sm font-medium bg-green-600 text-white hover:bg-green-700 px-3 py-1.5 rounded-md transition-colors disabled:opacity-50">
                          {importMutation.isPending ? 'Đang xử lý...' : 'Nghiệm thu & nhập kho'}
                        </button>
                      )}
                    </div>
                  <div className="flex gap-1">
                    <button onClick={() => { setSelectedProc(proc); setTimeout(() => handlePrint(), 100); }} className="text-blue-600 hover:bg-blue-50 p-2 rounded-md transition-colors" title="In / Xuất PDF Phiếu này">
                      <Printer className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            ); })}
         </div>

         {/* Procurement Plan */}
         <div className="col-span-1 space-y-4">
            <div className="bg-slate-50 border rounded-xl p-5">
               <h3 className="font-bold text-lg mb-4 flex items-center gap-2"><ShoppingCart className="w-5 h-5 text-purple-600"/> Kế hoạch Tổng thể (BM.05.02)</h3>
               <p className="text-sm text-muted-foreground mb-4">HCTH tổng hợp các phiếu đề nghị thành kế hoạch mua sắm Quý/Năm.</p>
               {isHcth && (
                 <div className="space-y-2 mb-4">
                   <div className="grid grid-cols-2 gap-2">
                     {(['Định kỳ', 'Đột xuất'] as const).map((type) => (
                       <button
                         key={type}
                         type="button"
                         onClick={() => setPlanType(type)}
                         className={`rounded-md border px-3 py-2 text-sm font-medium ${planType === type ? 'border-purple-500 bg-purple-50 text-purple-700' : 'bg-white text-slate-700'}`}
                       >
                         {type}
                       </button>
                     ))}
                   </div>
                   <label htmlFor="plan-title" className="text-xs font-medium">Tên kế hoạch</label>
                   <input id="plan-title" value={planTitle} onChange={e => setPlanTitle(e.target.value)} className="w-full border rounded px-3 py-2 text-sm" placeholder="Tên kế hoạch" />
                   <div className="grid grid-cols-2 gap-2">
                     <input value={planPeriod} onChange={e => setPlanPeriod(e.target.value)} className="w-full border rounded px-3 py-2 text-sm" placeholder="Kỳ/Năm" />
                     <input type="number" value={planTargetYear} min={2020} max={2100} onChange={e => setPlanTargetYear(normalizeProcurementYear(e.target.value))} className="w-full border rounded px-3 py-2 text-sm" placeholder="Năm" />
                   </div>
                   <label htmlFor="plan-budget-source" className="text-xs font-medium">Nguồn kinh phí <span className="text-red-500">*</span></label>
                   <input id="plan-budget-source" value={planBudgetSource} onChange={e => setPlanBudgetSource(e.target.value)} className="w-full border rounded px-3 py-2 text-sm" />
                   <label htmlFor="plan-review-basis" className="text-xs font-medium">Căn cứ rà soát <span className="text-red-500">*</span></label>
                   <textarea id="plan-review-basis" value={planReviewBasis} onChange={e => setPlanReviewBasis(e.target.value)} className="w-full border rounded px-3 py-2 text-sm min-h-20" />
                   <label htmlFor="plan-note" className="text-xs font-medium">Ghi chú</label>
                   <textarea id="plan-note" value={planNote} onChange={e => setPlanNote(e.target.value)} className="w-full border rounded px-3 py-2 text-sm min-h-16" placeholder="Ghi chú kế hoạch"></textarea>
                   <button
                     onClick={() => {
                       const sourceProcurements = procurements
                         .filter(p => p.status === 'Đã lập kế hoạch')
                          .filter(p => !p.procurementPlanId)
                         .filter(p => planType === 'Định kỳ'
                           ? isAnnualProcurement(p.procurementType) && (p.targetYear || currentYear) === planTargetYear
                           : !isAnnualProcurement(p.procurementType))
                         .map(p => p._id);
                       if (sourceProcurements.length === 0) return toast.error('Cần ít nhất 1 phiếu đã lập kế hoạch.');
                        if (!planTitle.trim() || !planBudgetSource.trim() || !planReviewBasis.trim()) return toast.error('Nhập tên kế hoạch, nguồn kinh phí và căn cứ rà soát.');
                        createPlanMutation.mutate({
                          title: planTitle.trim(), period: planPeriod, planType, targetYear: planTargetYear,
                          note: planNote, budgetSource: planBudgetSource.trim(), reviewBasis: planReviewBasis.trim(), sourceProcurements,
                        });
                     }}
                     disabled={createPlanMutation.isPending}
                     className="w-full bg-purple-600 text-white rounded-md py-2 text-sm font-medium hover:bg-purple-700 disabled:cursor-not-allowed disabled:opacity-50"
                   >
                     Lập BM.05.02 từ phiếu đã thẩm định
                   </button>
                 </div>
               )}

               <div className="space-y-3">
                  {procurementPlans.length > 0 ? procurementPlans.map((plan) => (
                    <div key={plan._id} className="p-3 bg-white border rounded shadow-sm space-y-2">
                       <div className="flex items-center justify-between gap-2">
                         <p className="font-medium text-sm text-blue-700">{plan.title}</p>
                         <span className="text-[11px] rounded-full bg-slate-100 px-2 py-0.5">{plan.status}</span>
                       </div>
                       <p className="text-xs text-muted-foreground mt-1">
                         {plan.period} • {plan.items.length} hạng mục • {plan.totalEstimatedCost.toLocaleString('vi-VN')} VNĐ
                       </p>
                       <p className="text-xs text-muted-foreground">
                         {plan.planType || 'Đột xuất'}{plan.targetYear ? ` • Năm ${plan.targetYear}` : ''}
                         {plan.planningDeadline ? ` • Hạn trình ${formatDate(plan.planningDeadline)}` : ''}
                       </p>
                        <p className="text-xs text-muted-foreground">Nguồn kinh phí: {plan.budgetSource || 'Chưa khai báo'}</p>
                        {plan.rejectionReason && <div className="text-xs text-red-700"><p>Lý do từ chối: {plan.rejectionReason}</p>{(plan.rejectedBy || plan.rejectedDate) && <p className="opacity-80">{plan.rejectedBy ? `Người từ chối: ${plan.rejectedBy}` : ''}{plan.rejectedDate ? ` • ${formatDate(plan.rejectedDate)}` : ''}</p>}</div>}
                       <div className="flex gap-1">
                         <button
                           onClick={() => { setSelectedPlan(plan); setTimeout(() => handlePrintPlan(), 100); }}
                           className="text-xs bg-slate-100 text-slate-700 rounded px-2 py-1"
                         >
                           In BM.05.02
                         </button>
                         {isHcth && plan.status === 'Đang lập' && (
                            <><button onClick={() => openEditProcurementPlan(plan)} disabled={editPlanMutation.isPending || planStatusMutation.isPending} className="text-xs bg-slate-100 text-slate-700 rounded px-2 py-1 disabled:cursor-not-allowed disabled:opacity-50">Sửa nội dung</button><button onClick={() => submitPlanForApproval(plan)} disabled={planStatusMutation.isPending || editPlanMutation.isPending} className="text-xs bg-yellow-100 text-yellow-700 rounded px-2 py-1 disabled:cursor-not-allowed disabled:opacity-50">{planStatusMutation.isPending ? 'Đang xử lý...' : 'Trình duyệt'}</button></>
                         )}
                         {canApprove && plan.status === 'Chờ duyệt' && (
                           <>
                             <button onClick={() => planStatusMutation.mutate({ id: plan._id, status: 'TGĐ phê duyệt' })} disabled={planStatusMutation.isPending} className="text-xs bg-blue-100 text-blue-700 rounded px-2 py-1 disabled:cursor-not-allowed disabled:opacity-50">{planStatusMutation.isPending ? 'Đang xử lý...' : 'Duyệt'}</button>
                              <button onClick={() => { setRejectingPlan(plan); setPlanRejectionReason(''); }} disabled={planStatusMutation.isPending} className="text-xs bg-red-100 text-red-700 rounded px-2 py-1 disabled:cursor-not-allowed disabled:opacity-50">Từ chối</button>
                           </>
                         )}
                         {isHcth && plan.status === 'Từ chối' && (
                           <button onClick={() => openEditProcurementPlan(plan)} disabled={editPlanMutation.isPending || planStatusMutation.isPending} className="text-xs bg-slate-100 text-slate-700 rounded px-2 py-1 disabled:cursor-not-allowed disabled:opacity-50">Điều chỉnh theo ý kiến</button>
                         )}
                       </div>
                    </div>
                  )) : (
                    <div className="p-4 text-center text-muted-foreground text-sm">
                       <p>Chưa có kế hoạch mua sắm BM.05.02.</p>
                    </div>
                  )}
               </div>
            </div>
         </div>
      </div>

      {planningProc && (
        <div role="dialog" aria-modal="true" aria-labelledby="planning-dialog-title" className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-card w-full max-w-2xl rounded-xl border shadow-lg overflow-hidden">
            <div className="p-6 border-b flex justify-between items-center">
              <h2 id="planning-dialog-title" className="text-xl font-bold flex items-center gap-2"><FileCheck2 className="w-5 h-5 text-cyan-600" aria-hidden="true" />{planningProc.status === 'Chờ duyệt' ? 'Thẩm định và lập kế hoạch' : 'Lựa chọn nhà cung cấp'}</h2>
              <button type="button" aria-label="Đóng thẩm định" onClick={() => setPlanningProc(null)} disabled={updateStatusMutation.isPending || planningUploadCount > 0} className="min-h-11 min-w-11 p-2 hover:bg-slate-100 rounded disabled:cursor-not-allowed disabled:opacity-50"><X className="w-5 h-5" aria-hidden="true" /></button>
            </div>
            <div className="p-6 space-y-4 max-h-[70vh] overflow-auto">
                   {Object.keys(errors).length > 0 && (
                     <div role="alert" className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">
                       Vui lòng kiểm tra các trường bắt buộc được đánh dấu bên dưới.
                     </div>
                   )}
              <div className="rounded-md bg-slate-50 border p-3 text-sm">
                <p className="font-medium">{planningProc.title}</p>
                <p className="text-muted-foreground">Dự toán: {formatCurrency(planningProc.estimatedCost)} VNĐ</p>
                {planningProc.status !== 'Chờ duyệt' && (planningNeedsContract ? (
                  <p className="mt-2 flex items-center gap-1 text-orange-700"><AlertCircle className="w-4 h-4" /> Dự toán hoặc tổng báo giá được chọn từ 20 triệu đồng. HCTH trình hợp đồng để Tổng giám đốc duyệt.</p>
                ) : (
                  <p className="mt-2 flex items-center gap-1 text-blue-700"><AlertCircle className="w-4 h-4" /> Dưới 20 triệu đồng, cần tối thiểu 03 báo giá.</p>
                ))}
              </div>
              {planningErrors.length > 0 && (
                <div role="alert" tabIndex={-1} className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">
                  <p className="font-semibold">Cần bổ sung trước khi lưu:</p>
                  <ul className="mt-1 list-disc pl-5">{planningErrors.map((error) => <li key={error}>{error}</li>)}</ul>
                </div>
              )}
              {planningProc.status === 'Chờ duyệt' && <div className="space-y-1">
                <label htmlFor="hcth-opinion" className="text-sm font-medium">Ý kiến HCTH và kết quả rà soát <span className="text-red-500">*</span></label>
                <textarea id="hcth-opinion" value={hcthOpinion} onChange={e => setHcthOpinion(e.target.value)} className="w-full border rounded px-3 py-2 text-sm min-h-20" placeholder="Hiện trạng, nhu cầu, kiểm kê/thanh lý và khả năng kinh phí..." />
              </div>}
              {planningProc.status !== 'Chờ duyệt' && planningProc.estimatedCost < CONTRACT_THRESHOLD && <div className="space-y-3">
                <p className="font-medium text-sm">03 báo giá từ nhà cung cấp khác nhau <span className="text-red-500">*</span></p>
                {quotations.map((quote, index) => (
                  <fieldset key={index} className="grid grid-cols-1 sm:grid-cols-12 gap-2 rounded-md border p-3">
                    <legend className="px-1 text-xs font-medium">Báo giá {index + 1}</legend>
                    <div className="sm:col-span-4 space-y-1"><label htmlFor={`quote-supplier-${index}`} className="text-xs">Nhà cung cấp</label><input disabled={planningUploadCount > 0 || updateStatusMutation.isPending} id={`quote-supplier-${index}`} value={quote.supplier} onChange={e => setQuotations(qs => qs.map((q, i) => i === index ? { ...q, supplier: e.target.value } : q))} className="w-full border rounded px-2 py-1 text-sm" /></div>
                    <div className="sm:col-span-3 space-y-1"><label htmlFor={`quote-price-${index}`} className="text-xs">Tổng báo giá cả phiếu (VNĐ)</label><input disabled={planningUploadCount > 0 || updateStatusMutation.isPending} id={`quote-price-${index}`} type="number" min={1} value={quote.price} onChange={e => setQuotations(qs => qs.map((q, i) => i === index ? { ...q, price: parseInt(e.target.value) || 0 } : q))} className="w-full border rounded px-2 py-1 text-sm" /></div>
                    <div className="sm:col-span-5 space-y-1"><label htmlFor={`quote-file-${index}`} className="text-xs">File báo giá</label>
                    <input type="file" accept=".pdf,image/*" onChange={async e => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      setPlanningUploadCount((count) => count + 1);
                      try {
                        const url = await uploadWorkflowFile(file);
                        setQuotations(qs => qs.map((q, i) => i === index ? { ...q, attachment: url } : q));
                        toast.success('Đã tải báo giá');
                      } catch (err) {
                        toast.error(getErrorMessage(err, 'Lỗi tải báo giá'));
                      } finally {
                        setPlanningUploadCount((count) => Math.max(0, count - 1));
                      }
                    }} disabled={planningUploadCount > 0 || updateStatusMutation.isPending} id={`quote-file-${index}`} className="w-full text-xs disabled:opacity-50" />
                    {quote.attachment && <p className="text-xs text-emerald-700">File đã tải lên</p>}</div>
                  </fieldset>
                ))}
                <div className="space-y-1"><label htmlFor="selected-supplier" className="text-sm font-medium">Nhà cung cấp được chọn <span className="text-red-500">*</span></label>
                  <select disabled={planningUploadCount > 0 || updateStatusMutation.isPending} id="selected-supplier" value={selectedSupplier} onChange={e => { setSelectedSupplier(e.target.value); setContractNumber(''); setContractAttachment(''); }} className="w-full border rounded px-3 py-2 text-sm">
                    <option value="">Chọn từ danh sách báo giá</option>
                    {quotations.filter((quote) => quote.supplier.trim()).map((quote, index) => <option key={`${quote.supplier}-${index}`} value={quote.supplier}>{quote.supplier}</option>)}
                  </select>
                </div>
              </div>}
              {planningProc.status !== 'Chờ duyệt' && planningNeedsContract && <div className="space-y-3 rounded-md border p-3">
                {planningProc.estimatedCost >= CONTRACT_THRESHOLD && <div className="space-y-1"><label htmlFor="contract-supplier" className="text-sm font-medium">Nhà cung cấp được lựa chọn <span className="text-red-500">*</span></label><input disabled={planningUploadCount > 0 || updateStatusMutation.isPending} id="contract-supplier" value={selectedSupplier} onChange={e => setSelectedSupplier(e.target.value)} className="w-full border rounded px-3 py-2 text-sm" /></div>}
                <div className="space-y-1"><label htmlFor="contract-number" className="text-sm font-medium">Số hợp đồng <span className="text-red-500">*</span></label><input disabled={planningUploadCount > 0 || updateStatusMutation.isPending} id="contract-number" value={contractNumber} onChange={e => setContractNumber(e.target.value)} className="w-full border rounded px-3 py-2 text-sm" /></div>
                <label htmlFor="contract-file" className="text-sm font-medium">Tệp hợp đồng trình Tổng giám đốc <span className="text-red-500">*</span></label>
                <input type="file" accept=".pdf,image/*" onChange={async e => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  setPlanningUploadCount((count) => count + 1);
                  try {
                    setContractAttachment(await uploadWorkflowFile(file));
                    toast.success('Đã tải hợp đồng');
                  } catch (err) {
                    toast.error(getErrorMessage(err, 'Lỗi tải hợp đồng'));
                  } finally {
                    setPlanningUploadCount((count) => Math.max(0, count - 1));
                  }
                }} disabled={planningUploadCount > 0 || updateStatusMutation.isPending} id="contract-file" className="text-sm disabled:opacity-50" />
                {contractAttachment && <p className="text-xs text-green-600">Đã đính kèm hợp đồng.</p>}
              </div>}
              {planningUploadCount > 0 && <p role="status" aria-live="polite" className="text-sm text-blue-700">Đang tải chứng từ; chưa thể đóng hoặc lưu biểu mẫu...</p>}
            </div>
            <div className="p-6 border-t bg-slate-50 flex justify-end gap-2">
              <button onClick={() => setPlanningProc(null)} disabled={updateStatusMutation.isPending || planningUploadCount > 0} className="min-h-11 px-4 py-2 text-sm border rounded-md disabled:cursor-not-allowed disabled:opacity-50">Hủy</button>
              <button onClick={submitPlanning} disabled={updateStatusMutation.isPending || planningUploadCount > 0} className="min-h-11 px-4 py-2 text-sm bg-cyan-600 text-white rounded-md disabled:opacity-50">{planningUploadCount > 0 ? 'Đang tải tệp...' : updateStatusMutation.isPending ? 'Đang lưu...' : planningProc.status === 'Chờ duyệt' ? 'Hoàn tất thẩm định' : planningNeedsContract ? 'Trình hợp đồng' : 'Chốt báo giá và nhà cung cấp'}</button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Tạo Phiếu Đề nghị */}
      {isModalOpen && (
          <div role="dialog" aria-modal="true" aria-labelledby="procurement-form-title" className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
             <div className="bg-card w-full max-w-2xl rounded-xl border shadow-lg overflow-hidden animate-in zoom-in-95 duration-200">
                <div className="p-6 border-b flex justify-between items-center">
                   <h2 id="procurement-form-title" className="text-xl font-bold flex items-center gap-2"><ShoppingCart className="text-purple-600 w-5 h-5" aria-hidden="true"/> {revisingProcurement ? 'Điều chỉnh & gửi lại Phiếu BM.05.01' : 'Tạo Phiếu Đề nghị Mua sắm (BM.05.01)'}</h2>
                   <button type="button" onClick={closeProcurementForm} disabled={isUploading || addMutation.isPending || reviseMutation.isPending} aria-label="Đóng biểu mẫu" className="min-h-11 min-w-11 text-muted-foreground hover:bg-slate-100 p-2 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-500 disabled:cursor-not-allowed disabled:opacity-50"><X className="w-5 h-5" aria-hidden="true"/></button>
                </div>
                <form onSubmit={handleFormSubmit(onSubmitProc)}>
                <div className="p-6 space-y-4 max-h-[70vh] overflow-auto">
                   {revisingProcurement && (
                     <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                       <p className="font-semibold">Phiếu bị từ chối đang được điều chỉnh</p>
                       <p className="mt-1 whitespace-pre-wrap">{revisingProcurement.rejectionReason || 'Chưa có lý do từ chối trong dữ liệu cũ.'}</p>
                       <p className="mt-1 text-xs">Khi gửi lại, phiếu sẽ về trạng thái “Chờ duyệt”; kết quả thẩm định và chứng từ thương mại cũ sẽ được xóa để HCTH rà soát lại.</p>
                     </div>
                   )}
                   <div className="space-y-2">
                     <label className="text-sm font-medium">Tiêu đề phiếu đề nghị <span className="text-red-500">*</span></label>
                     <input type="text" {...register('title')} className={`flex h-10 w-full rounded-md border bg-background px-3 py-2 text-sm ${errors.title ? 'border-red-500' : 'border-input'}`} placeholder="VD: Đề nghị mua 5 Laptop Dell mới" />
                     {errors.title && <p className="text-xs text-red-500">{errors.title.message}</p>}
                   </div>
                   {!revisingProcurement ? <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="sm:col-span-2 space-y-2">
                         <label className="text-sm font-medium">Loại đề nghị</label>
                         <div className="grid grid-cols-2 gap-2">
                           {(['Đột xuất', 'Định kỳ'] as const).map((type) => (
                             <button
                               key={type}
                               type="button"
                               onClick={() => setProcurementType(type)}
                               className={`rounded-md border px-3 py-2 text-sm font-medium ${procurementType === type ? 'border-purple-500 bg-purple-50 text-purple-700' : 'bg-white text-slate-700'}`}
                             >
                               {type}
                             </button>
                           ))}
                         </div>
                      </div>
                      <div className="space-y-2">
                         <label className="text-sm font-medium">Năm kế hoạch</label>
                         <input type="number" min={2020} max={2100} value={targetYear} onChange={e => setTargetYear(normalizeProcurementYear(e.target.value))} className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm" />
                      </div>
                   </div> : <div className="rounded-md border bg-slate-50 px-3 py-2 text-sm"><span className="font-medium">Loại đề nghị:</span> Đột xuất • gửi lại qua đúng luồng thẩm định</div>}
                     <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                       <div className="space-y-2">
                          <label className="text-sm font-medium">Phòng/Đơn vị</label>
                          <input type="text" value={user.department} disabled className="flex h-10 w-full rounded-md border border-input bg-slate-100 px-3 py-2 text-sm text-muted-foreground" />
                       </div>
                       <div className="space-y-2">
                          <label className="text-sm font-medium">Người yêu cầu <span className="text-red-500">*</span></label>
                          <input type="text" {...register('requesterName')} className={`flex h-10 w-full rounded-md border bg-background px-3 py-2 text-sm ${errors.requesterName ? 'border-red-500' : 'border-input'}`} placeholder="VD: Nguyễn Văn A" />
                          {errors.requesterName && <p className="text-xs text-red-500">{errors.requesterName.message}</p>}
                       </div>
                    </div>

                    {procurementType === 'Định kỳ' && nowMs > ((procurementNotices.find((notice) => notice.targetYear === targetYear)?.requestExtension?.deadline ? new Date(procurementNotices.find((notice) => notice.targetYear === targetYear)!.requestExtension!.deadline) : getAnnualProcurementDeadlines(targetYear).requestDeadline).getTime()) && (
                      <div className="rounded-md border border-amber-200 bg-amber-50 p-3 space-y-2">
                        <p className="text-sm text-amber-800">Đã quá hạn gửi BM.05.01. {isHcth ? 'HCTH phải ghi rõ lý do gửi muộn.' : 'Tài khoản đơn vị không thể gửi muộn; vui lòng liên hệ HCTH.'}</p>
                        {isHcth && <><label htmlFor="annual-late-reason" className="text-sm font-medium">Lý do gửi muộn <span className="text-red-500">*</span></label><textarea id="annual-late-reason" value={annualLateReason} onChange={e => setAnnualLateReason(e.target.value)} className="w-full min-h-16 border rounded px-3 py-2 text-sm" /></>}
                      </div>
                    )}

                    <div className="space-y-2">
                      <label className="text-sm font-medium">Lý do đề nghị mua sắm <span className="text-red-500">*</span></label>
                      <textarea {...register('reason')} className={`flex min-h-[60px] w-full rounded-md border bg-background px-3 py-2 text-sm ${errors.reason ? 'border-red-500' : 'border-input'}`} placeholder="VD: Thay thế máy tính hỏng, mua cho nhân sự mới..."></textarea>
                      {errors.reason && <p className="text-xs text-red-500">{errors.reason.message}</p>}
                   </div>

                    <div className="space-y-2">
                       <label className="text-sm font-medium">Tổng dự toán</label>
                         <div className="flex h-10 w-full rounded-md border border-input bg-slate-50 px-3 py-2 text-sm font-medium text-purple-700">
                           {formatCurrency(totalCost)} VNĐ
                         </div>
                    </div>
                   <div className="space-y-2 border border-dashed p-4 rounded-lg bg-slate-50">
                      <h4 className="text-sm font-semibold mb-2">Danh sách thiết bị cần mua <span className="text-red-500">*</span></h4>
                      <table className="w-full text-sm">
                         <thead className="border-b">
                           <tr>
                             <th className="text-left py-1">Tên/Loại TB</th>
                             <th className="text-left py-1 w-20">ĐVT</th>
                             <th className="text-left py-1 w-20">SL</th>
                             <th className="text-left py-1">Đặc tính kỹ thuật</th>
                             <th className="text-left py-1">Đơn giá (VNĐ)</th>
                           </tr>
                         </thead>
                         <tbody>
                            {formItems.map((item, idx) => (
                              <tr key={idx}>
                                <td className="py-2 pr-2"><input type="text" value={item.name} onChange={e => updateItem(idx, 'name', e.target.value)} className="border rounded px-2 py-1 w-full text-xs" placeholder="Laptop Dell..." /></td>
                                <td className="py-2 pr-2"><input type="text" value={item.unit || 'Cái'} onChange={e => updateItem(idx, 'unit', e.target.value)} className="border rounded px-2 py-1 w-full text-xs" placeholder="Cái" /></td>
                                <td className="py-2 pr-2"><input type="number" value={item.quantity} onChange={e => updateItem(idx, 'quantity', parseInt(e.target.value) || 0)} className="border rounded px-2 py-1 w-full text-xs" /></td>
                                <td className="py-2 pr-2"><input type="text" value={item.specs || ''} onChange={e => updateItem(idx, 'specs', e.target.value)} className="border rounded px-2 py-1 w-full text-xs" placeholder="Đặc tính kỹ thuật" /></td>
                                <td className="py-2"><input type="number" value={item.estimatedPrice} onChange={e => updateItem(idx, 'estimatedPrice', parseInt(e.target.value) || 0)} className="border rounded px-2 py-1 w-full text-xs" placeholder="20000000" /></td>
                              </tr>
                            ))}
                         </tbody>
                      </table>
                      <button type="button" onClick={addItemRow} className="text-xs text-purple-600 font-medium hover:underline mt-2">+ Thêm dòng</button>
                   </div>

                   <div className="space-y-2">
                      <label htmlFor="procurement-supporting-file" className="text-sm font-medium">Tài liệu minh chứng ban đầu (tùy chọn)</label>
                      <p className="text-xs text-muted-foreground">Báo giá chính thức sẽ được HCTH nhập riêng khi thẩm định.</p>
                      <input id="procurement-supporting-file" type="file" accept=".pdf,image/*" onChange={handleFileUpload} className="flex w-full rounded-md border border-input bg-background px-3 py-2 text-sm file:border-0 file:bg-transparent file:text-sm file:font-medium" />
                      {isUploading && <p className="text-xs text-blue-500">Đang tải tài liệu lên...</p>}
                      {formAttachment && <p className="text-xs text-green-600">Đã đính kèm 1 file tài liệu.</p>}
                   </div>
                </div>
                <div className="p-6 border-t bg-slate-50 flex justify-end gap-2">
                    <button type="button" onClick={closeProcurementForm} disabled={isUploading || addMutation.isPending || reviseMutation.isPending} className="min-h-11 px-4 py-2 text-sm border rounded-md hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-500 disabled:cursor-not-allowed disabled:opacity-50">Hủy</button>
                   <button type="submit" disabled={formSubmitting || addMutation.isPending || reviseMutation.isPending || isUploading} className="min-h-11 px-4 py-2 text-sm bg-purple-600 text-white rounded-md hover:bg-purple-700 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-500">
                      {formSubmitting || addMutation.isPending || reviseMutation.isPending ? 'Đang gửi...' : revisingProcurement ? 'Lưu thay đổi & gửi lại' : 'Gửi HCTH thẩm định'}
                   </button>
                </div>
                </form>
             </div>
          </div>
      )}

      {handoverProc && handoverDraft && (
        <div className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-card w-full max-w-4xl rounded-xl border shadow-lg overflow-hidden">
            <div className="p-6 border-b flex justify-between items-center">
              <div><h2 className="text-xl font-bold">Nghiệm thu, bàn giao & nhập kho</h2><p className="text-sm text-muted-foreground">BM.HCTH.05.03 — chỉ nhập kho sau khi đủ biên bản đã ký.</p></div>
              <button onClick={() => setHandoverProc(null)} disabled={importMutation.isPending || handoverUploading} className="p-1 hover:bg-slate-100 rounded disabled:cursor-not-allowed disabled:opacity-50"><X className="w-5 h-5" /></button>
            </div>
            <div className="p-6 space-y-5 max-h-[72vh] overflow-auto">
              <div className="rounded-md bg-slate-50 border p-3 text-sm">
                <p className="font-medium">{handoverProc.title}</p>
                <p className="text-muted-foreground">{handoverProc.items.length} hạng mục sẽ được tạo thành tài sản.</p>
              </div>
              {handoverErrors.length > 0 && (
                <div role="alert" tabIndex={-1} className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">
                  <p className="font-semibold">Chưa thể xác nhận bàn giao:</p>
                  <ul className="mt-1 list-disc pl-5">{handoverErrors.map((error) => <li key={error}>{error}</li>)}</ul>
                </div>
              )}
              <fieldset className="rounded-md border p-4">
                <legend className="px-1 text-sm font-semibold">Thành phần tham gia</legend>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1"><label htmlFor="giver-name" className="text-sm font-medium">Bên giao HCTH — Họ tên *</label><input id="giver-name" value={handoverDraft.giverName || ''} onChange={e => setHandoverDraft({ ...handoverDraft, giverName: e.target.value })} className="w-full border rounded px-3 py-2 text-sm" /></div>
                  <div className="space-y-1"><label htmlFor="giver-position" className="text-sm font-medium">Chức vụ bên giao *</label><input id="giver-position" value={handoverDraft.giverPosition || ''} onChange={e => setHandoverDraft({ ...handoverDraft, giverPosition: e.target.value })} className="w-full border rounded px-3 py-2 text-sm" /></div>
                  <div className="space-y-1"><label htmlFor="receiver-name" className="text-sm font-medium">Bên nhận — Họ tên *</label><input id="receiver-name" value={handoverDraft.receiverName || ''} onChange={e => setHandoverDraft({ ...handoverDraft, receiverName: e.target.value })} className="w-full border rounded px-3 py-2 text-sm" /></div>
                  <div className="space-y-1"><label htmlFor="receiver-position" className="text-sm font-medium">Chức vụ bên nhận *</label><input id="receiver-position" value={handoverDraft.receiverPosition || ''} onChange={e => setHandoverDraft({ ...handoverDraft, receiverPosition: e.target.value })} className="w-full border rounded px-3 py-2 text-sm" /></div>
                </div>
              </fieldset>
              <fieldset className="rounded-md border p-4 space-y-3">
                <legend className="px-1 text-sm font-semibold">Thiết bị nghiệm thu</legend>
                {(handoverDraft.itemAcceptances || []).map((accepted, index) => (
                  <div key={accepted.itemId || index} className="grid grid-cols-1 sm:grid-cols-12 gap-2 rounded-md bg-slate-50 p-3">
                    <div className="sm:col-span-3 text-sm"><p className="font-medium">{handoverProc.items[index]?.name}</p><p className="text-xs text-muted-foreground">Yêu cầu: {handoverProc.items[index]?.quantity} {handoverProc.items[index]?.unit || 'Cái'}</p></div>
                    <div className="sm:col-span-2 space-y-1"><label htmlFor={`accepted-quantity-${index}`} className="text-xs">SL nghiệm thu</label><input id={`accepted-quantity-${index}`} type="number" min={1} max={handoverProc.items[index]?.quantity} value={accepted.acceptedQuantity} onChange={e => setHandoverDraft({ ...handoverDraft, itemAcceptances: handoverDraft.itemAcceptances!.map((item, i) => i === index ? { ...item, acceptedQuantity: Number(e.target.value) } : item) })} className="w-full border rounded px-2 py-1 text-sm" /></div>
                    <div className="sm:col-span-4 space-y-1"><label htmlFor={`accepted-condition-${index}`} className="text-xs">Tình trạng kỹ thuật</label><input id={`accepted-condition-${index}`} value={accepted.condition} onChange={e => setHandoverDraft({ ...handoverDraft, itemAcceptances: handoverDraft.itemAcceptances!.map((item, i) => i === index ? { ...item, condition: e.target.value } : item) })} className="w-full border rounded px-2 py-1 text-sm" /></div>
                    <div className="sm:col-span-3 space-y-1"><label htmlFor={`serials-${index}`} className="text-xs">Serial (cách nhau bằng dấu phẩy)</label><input id={`serials-${index}`} value={(accepted.serialNumbers || []).join(',')} onChange={e => setHandoverDraft({ ...handoverDraft, itemAcceptances: handoverDraft.itemAcceptances!.map((item, i) => i === index ? { ...item, serialNumbers: e.target.value.split(',') } : item) })} className="w-full border rounded px-2 py-1 text-sm" /></div>
                    <label className="sm:col-span-4 text-xs">Mẫu hồ sơ thiết bị
                      <select className="mt-1 min-h-11 w-full rounded border px-2 text-sm" value={accepted.typeCode || 'TB'}
                        onChange={e => setHandoverDraft({ ...handoverDraft, itemAcceptances: handoverDraft.itemAcceptances!.map((item, i) => i === index ? { ...item, typeCode: e.target.value } : item) })}>
                        {Object.entries(EQUIPMENT_TYPE_MAP).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
                      </select>
                    </label>
                  </div>
                ))}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1"><label htmlFor="technical-condition" className="text-sm font-medium">Tình trạng chung *</label><input id="technical-condition" value={handoverDraft.technicalCondition || ''} onChange={e => setHandoverDraft({ ...handoverDraft, technicalCondition: e.target.value })} className="w-full border rounded px-3 py-2 text-sm" /></div>
                  <div className="space-y-1"><label htmlFor="test-result" className="text-sm font-medium">Kết quả lắp đặt/chạy thử *</label><input id="test-result" value="Đạt" disabled className="w-full border rounded px-3 py-2 text-sm bg-slate-100" /></div>
                </div>
              </fieldset>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1"><label htmlFor="supplier" className="text-sm font-medium">Nhà cung cấp *</label><input id="supplier" value={handoverDraft.supplier || ''} onChange={e => setHandoverDraft({ ...handoverDraft, supplier: e.target.value })} className="w-full border rounded px-3 py-2 text-sm" /></div>
                <div className="space-y-1"><label htmlFor="supplier-phone" className="text-sm font-medium">Số điện thoại bảo hành *</label><input id="supplier-phone" type="tel" value={handoverDraft.supplierPhone || ''} onChange={e => setHandoverDraft({ ...handoverDraft, supplierPhone: e.target.value })} className="w-full border rounded px-3 py-2 text-sm" /></div>
                <div className="space-y-1"><label htmlFor="warranty-months" className="text-sm font-medium">Thời hạn bảo hành (tháng)</label><input id="warranty-months" type="number" min={0} value={handoverDraft.warrantyMonths || ''} onChange={e => setHandoverDraft({ ...handoverDraft, warrantyMonths: Number(e.target.value) || undefined })} className="w-full border rounded px-3 py-2 text-sm" /></div>
                <div className="space-y-1"><label htmlFor="warranty-until" className="text-sm font-medium">Hoặc ngày hết bảo hành</label><input id="warranty-until" type="date" value={handoverDraft.warrantyUntil?.slice(0, 10) || ''} onChange={e => setHandoverDraft({ ...handoverDraft, warrantyUntil: e.target.value })} className="w-full border rounded px-3 py-2 text-sm" /></div>
              </div>
              <div className="space-y-1"><label htmlFor="handover-accessories" className="text-sm font-medium">Phụ kiện/tài liệu kèm theo</label><input id="handover-accessories" value={handoverDraft.accessories || ''} onChange={e => setHandoverDraft({ ...handoverDraft, accessories: e.target.value })} className="w-full border rounded px-3 py-2 text-sm" /></div>
              <div className="space-y-1"><label htmlFor="acceptance-note" className="text-sm font-medium">Kết luận nghiệm thu *</label><textarea id="acceptance-note" value={handoverDraft.acceptanceNote || ''} onChange={e => setHandoverDraft({ ...handoverDraft, acceptanceNote: e.target.value })} className="w-full border rounded px-3 py-2 text-sm min-h-20" /></div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1"><label htmlFor="handover-date" className="text-sm font-medium">Ngày bàn giao *</label><input id="handover-date" type="date" value={handoverDraft.handoverDate?.slice(0, 10) || ''} onChange={e => setHandoverDraft({ ...handoverDraft, handoverDate: e.target.value })} className="w-full border rounded px-3 py-2 text-sm" /></div>
                <div className="space-y-1"><label htmlFor="signed-handover-file" className="text-sm font-medium">Biên bản BM.05.03 đã ký *</label><input id="signed-handover-file" type="file" accept=".pdf,image/*" onChange={async e => { const file = e.target.files?.[0]; if (!file) return; setHandoverUploading(true); try { const url = await uploadWorkflowFile(file); setHandoverDraft((current) => ({ ...current, handoverAttachment: url })); toast.success('Đã tải biên bản bàn giao'); } catch (error) { toast.error(getErrorMessage(error, 'Lỗi tải biên bản')); } finally { setHandoverUploading(false); } }} className="w-full text-sm" />{handoverDraft.handoverAttachment && <p className="text-xs text-emerald-700">File đã tải lên</p>}</div>
              </div>
              <label className="flex items-start gap-2 rounded-md border p-3 text-sm"><input type="checkbox" checked={Boolean(handoverDraft.usageGuidanceConfirmed)} onChange={e => setHandoverDraft({ ...handoverDraft, usageGuidanceConfirmed: e.target.checked })} className="mt-1" /> <span>Bên nhận xác nhận đã được hướng dẫn vận hành, sử dụng an toàn.</span></label>
              <label className="flex items-start gap-2 rounded-md border p-3 text-sm"><input type="checkbox" checked={Boolean(handoverDraft.receiverCommitmentConfirmed)} onChange={e => setHandoverDraft({ ...handoverDraft, receiverCommitmentConfirmed: e.target.checked })} className="mt-1" /> <span>Bên nhận cam kết sử dụng đúng mục đích, không tự ý tháo dỡ/sửa chữa và chịu trách nhiệm bảo quản.</span></label>
            </div>
            <div className="p-6 border-t bg-slate-50 flex justify-end gap-2">
              <button onClick={() => setHandoverProc(null)} disabled={importMutation.isPending || handoverUploading} className="px-4 py-2 text-sm border rounded-md disabled:cursor-not-allowed disabled:opacity-50">Hủy</button>
              <button onClick={submitHandover} disabled={importMutation.isPending || handoverUploading} className="px-4 py-2 text-sm bg-green-600 text-white rounded-md disabled:opacity-50">
                {importMutation.isPending || handoverUploading ? 'Đang xử lý...' : 'Xác nhận & nhập kho'}
              </button>
            </div>
          </div>
        </div>
      )}

      {editingProcurementPlan && (
        <div className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-card w-full max-w-2xl rounded-xl border shadow-lg overflow-hidden">
            <div className="p-6 border-b flex justify-between items-start gap-4">
              <div><h2 className="text-lg font-bold">Điều chỉnh kế hoạch mua sắm</h2>{editingProcurementPlan.rejectionReason && <p className="text-sm text-red-700 mt-1">Ý kiến trả lại: {editingProcurementPlan.rejectionReason}</p>}</div>
              <button onClick={() => setEditingProcurementPlan(null)} disabled={editPlanMutation.isPending} aria-label="Đóng" className="disabled:cursor-not-allowed disabled:opacity-50"><X className="w-5 h-5" /></button>
            </div>
            <div className="p-6 space-y-4 max-h-[70vh] overflow-auto">
              {editPlanErrors.length > 0 && <div role="alert" className="border border-red-200 bg-red-50 text-red-800 rounded p-3 text-sm"><p className="font-medium">Vui lòng kiểm tra:</p><ul className="list-disc pl-5">{editPlanErrors.map((error) => <li key={error}>{error}</li>)}</ul></div>}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="text-sm">Tên kế hoạch *<input value={editPlanTitle} onChange={e => setEditPlanTitle(e.target.value)} className="w-full h-10 border rounded px-3 mt-1" /></label>
                <label className="text-sm">Kỳ kế hoạch *<input value={editPlanPeriod} onChange={e => setEditPlanPeriod(e.target.value)} className="w-full h-10 border rounded px-3 mt-1" /></label>
              </div>
              <label className="block text-sm">Nguồn kinh phí *<input value={editPlanBudgetSource} onChange={e => setEditPlanBudgetSource(e.target.value)} className="w-full h-10 border rounded px-3 mt-1" /></label>
              <label className="block text-sm">Căn cứ rà soát *<textarea value={editPlanReviewBasis} onChange={e => setEditPlanReviewBasis(e.target.value)} className="w-full min-h-20 border rounded p-3 mt-1" /></label>
              <label className="block text-sm">Ghi chú<textarea value={editPlanNote} onChange={e => setEditPlanNote(e.target.value)} className="w-full min-h-16 border rounded p-3 mt-1" /></label>
              <fieldset className="border rounded p-4 space-y-2">
                <legend className="px-1 text-sm font-semibold">Phiếu đề nghị nguồn *</legend>
                {getEditablePlanSources(editingProcurementPlan).length === 0 ? <p className="text-sm text-muted-foreground">Không có phiếu phù hợp để tổng hợp.</p> : getEditablePlanSources(editingProcurementPlan).map((procurement) => (
                  <label key={procurement._id} className="flex items-start gap-2 rounded border p-3 text-sm">
                    <input type="checkbox" className="mt-1" checked={editPlanSourceIds.includes(procurement._id)} onChange={(event) => setEditPlanSourceIds((ids) => event.target.checked ? [...ids, procurement._id] : ids.filter((id) => id !== procurement._id))} />
                    <span><strong>{procurement.title}</strong><span className="block text-xs text-muted-foreground">{procurement.department} • {formatCurrency(procurement.estimatedCost)} VNĐ</span></span>
                  </label>
                ))}
              </fieldset>
            </div>
            <div className="p-6 border-t bg-slate-50 flex justify-end gap-2"><button onClick={() => setEditingProcurementPlan(null)} disabled={editPlanMutation.isPending} className="px-4 py-2 text-sm border rounded disabled:cursor-not-allowed disabled:opacity-50">Hủy</button><button onClick={submitEditProcurementPlan} disabled={editPlanMutation.isPending} className="px-4 py-2 text-sm bg-blue-600 text-white rounded disabled:opacity-50">{editPlanMutation.isPending ? 'Đang lưu...' : 'Lưu điều chỉnh'}</button></div>
          </div>
        </div>
      )}

      {rejectingProcurement && (
        <div className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="procurement-rejection-title" className="bg-card w-full max-w-lg rounded-xl border shadow-lg overflow-hidden">
            <div className="p-6 border-b flex items-center justify-between gap-3">
              <div>
                <h2 id="procurement-rejection-title" className="text-lg font-bold">{getCommercialStage(rejectingProcurement) === 'pending' ? 'Trả lại hợp đồng cho HCTH' : 'Từ chối phiếu mua sắm'}</h2>
                <p className="mt-1 text-sm text-muted-foreground">{rejectingProcurement.title}</p>
              </div>
              <button type="button" onClick={() => { setRejectingProcurement(null); setProcurementRejectionError(''); }} disabled={updateStatusMutation.isPending} aria-label="Đóng" className="p-2 rounded hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:cursor-not-allowed disabled:opacity-50"><X className="w-5 h-5" /></button>
            </div>
            <div className="p-6 space-y-2">
              <label htmlFor="procurement-rejection-reason" className="text-sm font-medium">Lý do và yêu cầu điều chỉnh <span className="text-red-500">*</span></label>
              <textarea
                id="procurement-rejection-reason"
                autoFocus
                value={procurementRejectionReason}
                onChange={(event) => { setProcurementRejectionReason(event.target.value); if (event.target.value.trim()) setProcurementRejectionError(''); }}
                onBlur={() => { if (!procurementRejectionReason.trim()) setProcurementRejectionError('Nhập lý do và yêu cầu điều chỉnh.'); }}
                aria-invalid={Boolean(procurementRejectionError)}
                aria-describedby={procurementRejectionError ? 'procurement-rejection-error' : 'procurement-rejection-help'}
                maxLength={3000}
                className={`w-full min-h-28 rounded-md border px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 ${procurementRejectionError ? 'border-red-500' : 'border-input'}`}
              />
              {procurementRejectionError
                ? <p id="procurement-rejection-error" role="alert" className="text-sm text-red-600">{procurementRejectionError}</p>
                : <p id="procurement-rejection-help" className="text-xs text-muted-foreground">{getCommercialStage(rejectingProcurement) === 'pending' ? 'HCTH sẽ nhận ý kiến này để chỉnh hợp đồng và trình lại.' : 'Đơn vị lập phiếu sẽ nhận ý kiến này để điều chỉnh và gửi lại.'}</p>}
            </div>
            <div className="p-6 border-t bg-slate-50 flex justify-end gap-2">
              <button type="button" onClick={() => { setRejectingProcurement(null); setProcurementRejectionError(''); }} disabled={updateStatusMutation.isPending} className="min-h-11 px-4 py-2 text-sm border rounded-md hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 disabled:cursor-not-allowed disabled:opacity-50">Hủy</button>
              <button type="button" onClick={submitProcurementRejection} disabled={updateStatusMutation.isPending} className="min-h-11 px-4 py-2 text-sm bg-red-600 text-white rounded-md hover:bg-red-700 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500">
                {updateStatusMutation.isPending ? 'Đang xử lý...' : getCommercialStage(rejectingProcurement) === 'pending' ? 'Trả lại hợp đồng' : 'Xác nhận từ chối'}
              </button>
            </div>
          </div>
        </div>
      )}

      {rejectingPlan && (
        <div className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-card w-full max-w-md rounded-xl border shadow-lg overflow-hidden">
            <div className="p-6 border-b flex justify-between items-center"><h2 className="text-lg font-bold">Từ chối kế hoạch mua sắm</h2><button onClick={() => setRejectingPlan(null)} disabled={planStatusMutation.isPending} aria-label="Đóng" className="disabled:cursor-not-allowed disabled:opacity-50"><X className="w-5 h-5" /></button></div>
            <div className="p-6 space-y-2"><label htmlFor="proc-plan-rejection" className="text-sm font-medium">Lý do và yêu cầu điều chỉnh <span className="text-red-500">*</span></label><textarea id="proc-plan-rejection" value={planRejectionReason} onChange={e => setPlanRejectionReason(e.target.value)} className="w-full min-h-24 border rounded px-3 py-2 text-sm" /></div>
            <div className="p-6 border-t bg-slate-50 flex justify-end gap-2"><button onClick={() => setRejectingPlan(null)} disabled={planStatusMutation.isPending} className="px-4 py-2 text-sm border rounded disabled:cursor-not-allowed disabled:opacity-50">Hủy</button><button onClick={() => planRejectionReason.trim() ? planStatusMutation.mutate({ id: rejectingPlan._id, status: 'Từ chối', rejectionReason: planRejectionReason.trim() }) : toast.error('Nhập lý do từ chối.')} disabled={planStatusMutation.isPending} className="px-4 py-2 text-sm bg-red-600 text-white rounded disabled:opacity-50">{planStatusMutation.isPending ? 'Đang xử lý...' : 'Xác nhận từ chối'}</button></div>
          </div>
        </div>
      )}

      {showNoticeModal && (
        <div className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-card w-full max-w-lg rounded-xl border shadow-lg overflow-hidden">
            <div className="p-6 border-b flex justify-between"><div><h2 className="text-lg font-bold">{editingNoticeId ? 'Sửa dự thảo thông báo' : `Lập thông báo nhu cầu năm ${currentYear}`}</h2><p className="text-sm text-muted-foreground">Lưu dự thảo trước khi ban hành.</p></div><button onClick={() => { setShowNoticeModal(false); setEditingNoticeId(null); }} disabled={createNoticeMutation.isPending || editNoticeMutation.isPending || noticeUploading} aria-label="Đóng" className="disabled:cursor-not-allowed disabled:opacity-50"><X className="w-5 h-5" /></button></div>
            <div className="p-6 space-y-3"><label htmlFor="notice-title" className="block text-sm">Tiêu đề *<input id="notice-title" value={noticeTitle} onChange={e => setNoticeTitle(e.target.value)} className="w-full h-10 border rounded px-3 mt-1" /></label><label htmlFor="notice-content" className="block text-sm">Nội dung *<textarea id="notice-content" value={noticeContent} onChange={e => setNoticeContent(e.target.value)} className="w-full min-h-28 border rounded p-3 mt-1" /></label><label htmlFor="notice-file" className="block text-sm">Văn bản thông báo *<input id="notice-file" type="file" accept=".pdf,image/*" onChange={async e => { const file = e.target.files?.[0]; if (!file) return; setNoticeUploading(true); try { setNoticeAttachment(await uploadWorkflowFile(file)); toast.success('Đã tải văn bản'); } catch (error) { toast.error(getErrorMessage(error, 'Lỗi tải văn bản')); } finally { setNoticeUploading(false); } }} className="w-full mt-1" />{noticeAttachment && <span className="text-xs text-emerald-700">Đã có file văn bản</span>}</label></div>
            <div className="p-6 border-t bg-slate-50 flex justify-end gap-2"><button onClick={() => { setShowNoticeModal(false); setEditingNoticeId(null); }} disabled={createNoticeMutation.isPending || editNoticeMutation.isPending || noticeUploading} className="px-4 py-2 text-sm border rounded disabled:cursor-not-allowed disabled:opacity-50">Hủy</button><button onClick={() => { if (!noticeTitle.trim() || !noticeContent.trim() || !noticeAttachment) return toast.error('Nhập đủ tiêu đề, nội dung và file thông báo.'); const payload = { title: noticeTitle.trim(), content: noticeContent.trim(), attachment: noticeAttachment }; if (editingNoticeId) editNoticeMutation.mutate({ id: editingNoticeId, payload }); else createNoticeMutation.mutate({ targetYear: currentYear, ...payload }); }} disabled={createNoticeMutation.isPending || editNoticeMutation.isPending || noticeUploading} className="px-4 py-2 text-sm bg-blue-600 text-white rounded disabled:opacity-50">{createNoticeMutation.isPending || editNoticeMutation.isPending ? 'Đang lưu...' : 'Lưu dự thảo'}</button></div>
          </div>
        </div>
      )}

      {extensionNotice && (
        <div className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-card w-full max-w-lg rounded-xl border shadow-lg overflow-hidden">
            <div className="p-6 border-b flex justify-between items-start"><div><h2 className="text-lg font-bold">Gia hạn {extensionType === 'REQUEST' ? 'nhận phiếu BM.05.01' : 'trình kế hoạch BM.05.02'}</h2><p className="text-sm text-muted-foreground mt-1">Hạn hiện tại: {formatDate(extensionType === 'REQUEST' ? extensionNotice.requestExtension?.deadline || extensionNotice.requestDeadline : extensionNotice.planExtension?.deadline || extensionNotice.planDeadline)}</p></div><button onClick={() => setExtensionNotice(null)} disabled={extendNoticeMutation.isPending || noticeUploading} aria-label="Đóng" className="disabled:cursor-not-allowed disabled:opacity-50"><X className="w-5 h-5" /></button></div>
            <div className="p-6 space-y-3">
              {extensionErrors.length > 0 && <div role="alert" className="border border-red-200 bg-red-50 text-red-800 rounded p-3 text-sm"><ul className="list-disc pl-5">{extensionErrors.map((error) => <li key={error}>{error}</li>)}</ul></div>}
              <label htmlFor="extension-deadline" className="block text-sm">Hạn mới *<input id="extension-deadline" type="date" value={extensionDeadline} onChange={e => setExtensionDeadline(e.target.value)} className="w-full h-10 border rounded px-3 mt-1" /></label>
              <label htmlFor="extension-reason" className="block text-sm">Lý do gia hạn *<textarea id="extension-reason" value={extensionReason} onChange={e => setExtensionReason(e.target.value)} className="w-full min-h-24 border rounded p-3 mt-1" /></label>
              <label htmlFor="extension-file" className="block text-sm">Văn bản gia hạn đã ký *<input id="extension-file" type="file" accept=".pdf,image/*" onChange={async e => { const file = e.target.files?.[0]; if (!file) return; setNoticeUploading(true); try { setExtensionAttachment(await uploadWorkflowFile(file)); toast.success('Đã tải văn bản gia hạn'); } catch (error) { toast.error(getErrorMessage(error, 'Lỗi tải văn bản gia hạn')); } finally { setNoticeUploading(false); } }} className="w-full mt-1" />{extensionAttachment && <span className="text-xs text-emerald-700">File đã tải lên</span>}</label>
            </div>
            <div className="p-6 border-t bg-slate-50 flex justify-end gap-2"><button onClick={() => setExtensionNotice(null)} disabled={extendNoticeMutation.isPending || noticeUploading} className="px-4 py-2 text-sm border rounded disabled:cursor-not-allowed disabled:opacity-50">Hủy</button><button onClick={submitNoticeExtension} disabled={extendNoticeMutation.isPending || noticeUploading} className="px-4 py-2 text-sm bg-blue-600 text-white rounded disabled:opacity-50">{extendNoticeMutation.isPending ? 'Đang lưu...' : 'Xác nhận gia hạn'}</button></div>
          </div>
        </div>
      )}

      {latePlan && (
        <div className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-card w-full max-w-md rounded-xl border shadow-lg overflow-hidden"><div className="p-6 border-b"><h2 className="text-lg font-bold">Trình kế hoạch muộn hạn</h2><p className="text-sm text-muted-foreground mt-1">BM.05.02 đã qua hạn hiệu lực; cần lưu lý do.</p></div><div className="p-6"><label htmlFor="plan-late-reason" className="text-sm font-medium">Lý do trình muộn *</label><textarea id="plan-late-reason" value={planLateReason} onChange={e => setPlanLateReason(e.target.value)} className="w-full min-h-24 border rounded p-3 mt-1" /></div><div className="p-6 border-t bg-slate-50 flex justify-end gap-2"><button onClick={() => setLatePlan(null)} disabled={planStatusMutation.isPending} className="px-4 py-2 text-sm border rounded disabled:cursor-not-allowed disabled:opacity-50">Hủy</button><button onClick={() => planLateReason.trim() ? planStatusMutation.mutate({ id: latePlan._id, status: 'Chờ duyệt', lateReason: planLateReason.trim() }) : toast.error('Nhập lý do trình muộn.')} disabled={planStatusMutation.isPending} className="px-4 py-2 text-sm bg-yellow-600 text-white rounded disabled:opacity-50">{planStatusMutation.isPending ? 'Đang xử lý...' : 'Trình duyệt'}</button></div></div>
        </div>
      )}

      <ProcurementPrintTemplate selectedProc={selectedProc} printRef={printRef} />
      <ProcurementPlanPrintTemplate selectedPlan={selectedPlan} printRef={planPrintRef} formatCurrency={formatCurrency} />
      <ProcurementHandoverPrintTemplate procurement={printedHandover?.procurement || null} handover={printedHandover?.handover || null} printRef={handoverPrintRef} />
    </div>
  );
}
