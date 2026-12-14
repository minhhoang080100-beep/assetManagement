import { useRef } from 'react';
import { ArrowLeft, Settings, Clock, Wrench, CheckCircle2, AlertTriangle, Package, Calendar, MapPin, QrCode, ClipboardList, FileText } from 'lucide-react';
import { NavLink, useOutletContext, useParams, useSearchParams } from 'react-router-dom';

import { useReactToPrint } from 'react-to-print';
import api from '../lib/api';
import { useQuery } from '@tanstack/react-query';
import QRPrintTemplate from '../components/templates/QRPrintTemplate';
import QueryErrorState from '../components/QueryErrorState';
import type { AuthUser, Equipment, Repair } from '../lib/types';
import { EQUIPMENT_TYPE_MAP } from '../lib/constants';
import { isHcthRole } from '../lib/access';
import { equipmentTypeCode } from '../lib/equipmentProfile';
import EquipmentProfile, { EquipmentAssessmentPanel } from '../components/EquipmentProfile';
import EquipmentStatusBadge from '../components/EquipmentStatusBadge';
import RepairRecommendationPanel from '../components/RepairRecommendationPanel';
import InventoryConditionValue from '../components/InventoryConditionValue';
import EquipmentFormPrintAction from '../components/EquipmentFormPrintAction';
import EquipmentSubmissionForm from '../components/EquipmentSubmissionForm';
import { canSubmitEquipmentInfo } from '../lib/equipmentSubmissions';

export default function EquipmentDetail() {
  const { id } = useParams<{ id: string }>();
  const { user } = useOutletContext<{ user: AuthUser }>();
  const qrPrintRef = useRef(null);
  const [search, setSearch] = useSearchParams();
  const assessmentOpen = search.get('assessment') === '1';
  const formOpen = !assessmentOpen && search.get('boSung') === '1';
  function setEditor(mode: 'assessment' | 'boSung' | null) {
    const next = new URLSearchParams(search);
    next.delete('boSung');
    next.delete('assessment');
    if (mode) next.set(mode, '1');
    setSearch(next, { replace: true });
  }

  const handlePrintQR = useReactToPrint({
    contentRef: qrPrintRef,
    documentTitle: `QR_Code_${id}`,
  });

  const equipmentQuery = useQuery({
    queryKey: ['equipments', id],
    queryFn: () => api.get<Equipment>(`/api/equipments/${encodeURIComponent(id ?? '')}`)
  });
  const { data: equipment, isLoading: loadingEq } = equipmentQuery;

  const repairQuery = useQuery({
    queryKey: ['repairs'],
    queryFn: () => api.get<Repair[]>('/api/repairs')
  });
  const { data: allRepairs = [], isLoading: loadingRep } = repairQuery;

  const loading = loadingEq || loadingRep;
  const repairs = equipment ? allRepairs.filter((r) => r.equipmentId
    ? r.equipmentId === equipment._id : Boolean(r.equipmentCode) && r.department === equipment.department
      && [equipment.code, equipment.legacyCode].includes(r.equipmentCode)) : [];
  const pendingRepairs = repairs.filter((r) => r.status !== 'Đã hoàn thành');
  const history = [...(equipment?.history || [])].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  const formatDate = (d: string) => d ? new Date(d).toLocaleDateString('vi-VN') : '';

  const getAge = (year?: number | null) => {
    if (!year) return { text: 'Chưa rõ', color: 'text-slate-600' };
    const age = new Date().getFullYear() - year;
    if (age <= 1) return { text: 'Mới (< 1 năm)', color: 'text-green-600' };
    if (age <= 3) return { text: `${age} năm`, color: 'text-blue-600' };
    if (age <= 5) return { text: `${age} năm`, color: 'text-orange-600' };
    return { text: `${age} năm (Cũ)`, color: 'text-red-600' };
  };

  if (equipmentQuery.isError || repairQuery.isError) return (
    <QueryErrorState
      message="Không thể tải đủ lý lịch thiết bị và phiếu sửa chữa. Vui lòng thử lại; đây không phải trạng thái “không có dữ liệu”."
      onRetry={() => { void Promise.all([equipmentQuery.refetch(), repairQuery.refetch()]); }}
      isRetrying={equipmentQuery.isFetching || repairQuery.isFetching}
    />
  );

  if (loading) return (
    <div className="flex items-center justify-center p-16">
      <div className="text-center space-y-3">
        <div className="w-8 h-8 border-2 border-primary/30 border-t-primary rounded-full animate-spin mx-auto" />
        <p className="text-muted-foreground">Đang tải lý lịch thiết bị...</p>
      </div>
    </div>
  );

  if (!equipment) return (
    <div className="flex flex-col items-center justify-center p-16 space-y-4">
      <AlertTriangle className="w-12 h-12 text-orange-400" />
      <h2 className="text-xl font-bold">Không tìm thấy thiết bị</h2>
      <p className="text-muted-foreground">Mã <span className="font-mono">{id}</span> không tồn tại trong hệ thống.</p>
      <NavLink to="/equipment" className="text-primary hover:underline text-sm font-medium">← Quay về danh sách</NavLink>
    </div>
  );

  const age = getAge(equipment.purchaseYear);
  const canSubmit = canSubmitEquipmentInfo(user, equipment);

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      {/* Header */}
      <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
         <div className="flex items-center gap-4">
            <NavLink to="/equipment" className="p-2 border rounded-md hover:bg-slate-50 transition-colors" title="Quay lại danh sách">
               <ArrowLeft className="w-4 h-4" />
            </NavLink>
            <div>
                <div className="flex items-center gap-3">
                   <h1 className="text-2xl font-bold tracking-tight">{equipment.name}</h1>
                   <span><span className="sr-only">Tình trạng hồ sơ: </span><EquipmentStatusBadge equipment={equipment} /></span>
                </div>
                <p className="text-muted-foreground mt-1 font-mono text-sm">Mã: {equipment.code}</p>
                {equipment.legacyCode && <p className="text-muted-foreground font-mono text-sm">Mã cũ: {equipment.legacyCode}</p>}
                {equipment.importedCode && <p className="text-muted-foreground font-mono text-sm">Mã nguồn: {equipment.importedCode}</p>}
            </div>
         </div>
         <div className="flex gap-2 flex-wrap">
            {canSubmit && !formOpen && !assessmentOpen && <button type="button" className="inline-flex min-h-11 items-center rounded-md border px-4 text-sm font-medium" onClick={() => setEditor('boSung')}>Bổ sung thông tin</button>}
            <EquipmentFormPrintAction key={equipment.code} kind="card" equipment={equipment} repairs={allRepairs} />
            <NavLink to="/maintenance-plan" className="inline-flex items-center justify-center rounded-md text-sm font-medium bg-blue-600 text-white hover:bg-blue-700 h-10 px-4 py-2 transition-colors" title="Mở quy trình kế hoạch và nghiệm thu bảo dưỡng">
               <ClipboardList className="mr-2 h-4 w-4" /> Quy trình Bảo dưỡng
            </NavLink>
            <NavLink to={`/movements?code=${encodeURIComponent(equipment.code)}`} className="inline-flex min-h-11 items-center justify-center rounded-md border px-4 text-sm font-medium">
               <FileText className="mr-2 h-4 w-4" /> Giao nhận và lịch sử
            </NavLink>
            <button onClick={() => handlePrintQR()} className="inline-flex items-center justify-center rounded-md text-sm font-medium bg-slate-100 text-slate-700 hover:bg-slate-200 border h-10 px-4 py-2 transition-colors" title="In mã QR dán lên thiết bị">
               <QrCode className="mr-2 h-4 w-4" /> In Tem QR
            </button>
            {equipment._id && !equipment.archivedAt && equipment.status !== 'Thanh lý' && (user.role !== 'DEPUTY_DIRECTOR' || user.department === equipment.department) &&
            <NavLink to={'/maintenance?equipmentId=' + encodeURIComponent(equipment._id)} className="inline-flex items-center justify-center rounded-md text-sm font-medium bg-orange-500 text-white hover:bg-orange-600 h-10 px-4 py-2 transition-colors">
               <Wrench className="mr-2 h-4 w-4" /> Báo hỏng
            </NavLink>}
         </div>
      </div>

      {canSubmit && formOpen && <EquipmentSubmissionForm key={equipment._id ?? equipment.code} user={user} asset={equipment}
        onDone={() => setEditor(null)} onCancel={() => setEditor(null)} />}

      {/* Summary Cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-4">
        <div className="rounded-lg border bg-card p-4 flex items-center gap-3">
          <div className="p-2 bg-blue-50 rounded-lg"><ClipboardList className="w-5 h-5 text-blue-600" /></div>
          <div>
            <p className="text-xs text-muted-foreground">Tỷ lệ kiểm kê 2026</p>
            <InventoryConditionValue condition={equipment.inventoryCondition} />
          </div>
        </div>
        <div className="rounded-lg border bg-card p-4 flex items-center gap-3">
          <div className="p-2 bg-blue-50 rounded-lg"><Package className="w-5 h-5 text-blue-600" /></div>
          <div>
            <p className="text-xs text-muted-foreground">Loại thiết bị</p>
            <p className="font-medium text-sm">{EQUIPMENT_TYPE_MAP[equipmentTypeCode(equipment)]}</p>
          </div>
        </div>
        <div className="rounded-lg border bg-card p-4 flex items-center gap-3">
          <div className="p-2 bg-green-50 rounded-lg"><Calendar className="w-5 h-5 text-green-600" /></div>
          <div>
            <p className="text-xs text-muted-foreground">Tuổi thiết bị</p>
            <p className={`font-medium text-sm ${age.color}`}>{age.text}</p>
          </div>
        </div>
        <div className="rounded-lg border bg-card p-4 flex items-center gap-3">
          <div className="p-2 bg-purple-50 rounded-lg"><MapPin className="w-5 h-5 text-purple-600" /></div>
          <div>
            <p className="text-xs text-muted-foreground">Đơn vị sử dụng</p>
            <p className="font-medium text-sm">{equipment.department}</p>
          </div>
        </div>
        <div className="rounded-lg border bg-card p-4 flex items-center gap-3">
          <div className="p-2 bg-orange-50 rounded-lg"><Wrench className="w-5 h-5 text-orange-600" /></div>
          <div>
            <p className="text-xs text-muted-foreground">Số lần sửa chữa</p>
            <p className="font-medium text-sm">{repairs.length} lần</p>
          </div>
        </div>
      </div>

      <EquipmentAssessmentPanel key={equipment._id ?? equipment.code} asset={equipment} user={user} open={assessmentOpen}
        onToggle={open => setEditor(open ? 'assessment' : null)} />
      <RepairRecommendationPanel key={'repair-' + equipment._id} asset={equipment} operatorName={user.fullName || user.username} />
      {(equipment.disposalReceipt || equipment.archivedAt) && <section className="space-y-2 rounded-xl border bg-card p-4 text-sm">
        <h2 className="font-semibold">Lịch sử kết thúc sử dụng</h2>
        {equipment.archivedAt && <p>Hồ sơ đã lưu trữ ngày {formatDate(equipment.archivedAt)}.</p>}
        {equipment.disposalReceipt && <>
          <p>Quyết định · {equipment.disposalReceipt.decisionReference ?? 'Chưa ghi số quyết định'}</p>
          {equipment.disposalReceipt.execution?.reference && <p>{equipment.disposalReceipt.execution.method} · {equipment.disposalReceipt.execution.recipient} · {equipment.disposalReceipt.execution.performedOn} · {equipment.disposalReceipt.execution.reference}</p>}
          <p>{equipment.disposalReceipt.writeOff?.recordedAt ? 'Kế toán đã xác nhận ghi giảm' : 'Chờ đối chiếu ghi giảm'}</p>
        </>}
      </section>}
      <EquipmentProfile key={equipment.code} asset={equipment} editable={isHcthRole(user.role) && equipment.status !== 'Thanh lý' && !equipment.archivedAt} />

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
         {/* Info Card */}
         <div className="rounded-xl border bg-card text-card-foreground shadow-sm p-6 col-span-1">
            <h3 className="font-semibold leading-none tracking-tight mb-4 flex items-center gap-2">
               <Settings className="w-5 h-5 text-primary" /> Thông tin kỹ thuật
            </h3>
            <div className="space-y-4">
               <div className="p-3 bg-slate-50 rounded-lg">
                  <p className="text-xs text-muted-foreground uppercase tracking-wider mb-1">Mã thiết bị</p>
                  <p className="font-mono font-bold text-primary">{equipment.code}</p>
               </div>
               <div>
                  <p className="text-sm text-muted-foreground">Đơn vị sử dụng</p>
                  <p className="font-medium">{equipment.department}</p>
               </div>
               <div>
                  <p className="text-sm text-muted-foreground">Năm mua ghi trong danh mục</p>
                  <p className="font-medium">{equipment.purchaseYear ?? 'Chưa xác định'}</p>
               </div>
               <div>
                  <p className="text-sm text-muted-foreground">Đơn giá</p>
                  <p className="font-medium">{equipment.price == null ? 'Chưa xác định' : equipment.price.toLocaleString('vi-VN') + ' đồng'}</p>
               </div>
               <div>
                  <p className="text-sm text-muted-foreground">Đặc tính kỹ thuật</p>
                  <p className="font-medium text-sm">{equipment.specs || 'Chưa cập nhật'}</p>
               </div>
               <div>
                  <p className="text-sm text-muted-foreground">Tình trạng hồ sơ</p>
                  <EquipmentStatusBadge equipment={equipment} />
               </div>
            </div>
         </div>

         {/* History Timeline */}
         <div className="rounded-xl border bg-card text-card-foreground shadow-sm p-6 col-span-2">
            <h3 className="font-semibold leading-none tracking-tight mb-6 flex items-center gap-2">
               <Clock className="w-5 h-5 text-primary" /> Lý lịch vòng đời thiết bị
            </h3>

            <div className="relative border-l border-slate-200 ml-3 space-y-8">
               {history.map((event, index) => (
                 <div key={event._id || `${event.type}-${event.date}-${index}`} className="relative pl-6">
                   <span className={`absolute -left-[1.35rem] bg-background border p-1.5 rounded-full flex items-center justify-center ${
                     event.type === 'Sửa chữa' ? 'border-orange-200' :
                     event.type === 'Nhập kho' || event.type === 'Nghiệm thu mới' ? 'border-green-200' :
                     'border-blue-200'
                   }`}>
                     {event.type === 'Sửa chữa' ? <Wrench className="w-4 h-4 text-orange-500" /> :
                      event.type === 'Nhập kho' || event.type === 'Nghiệm thu mới' ? <CheckCircle2 className="w-4 h-4 text-green-500" /> :
                      <ClipboardList className="w-4 h-4 text-blue-500" />}
                   </span>
                   <div className="flex justify-between items-start mb-1">
                      <h4 className="font-medium text-blue-600">{event.type}</h4>
                      <span className="text-xs text-muted-foreground bg-slate-100 px-2 py-1 rounded">{formatDate(event.date)}</span>
                   </div>
                   <p className="text-sm text-muted-foreground">{event.description}</p>
                 </div>
               ))}

               {pendingRepairs.map((repair) => (
                 <div key={repair._id} className="relative pl-6">
                   <span className={`absolute -left-[1.35rem] bg-background border p-1.5 rounded-full flex items-center justify-center ${
                     repair.status === 'Đã hoàn thành' ? 'border-green-200' :
                     repair.status === 'Đang sửa chữa' ? 'border-orange-200' :
                     'border-yellow-200'
                   }`}>
                     {repair.status === 'Đã hoàn thành' ? <CheckCircle2 className="w-4 h-4 text-green-500" /> :
                      repair.status === 'Đang sửa chữa' ? <Wrench className="w-4 h-4 text-orange-500" /> :
                      <AlertTriangle className="w-4 h-4 text-yellow-500" />}
                   </span>
                   <div className="flex justify-between items-start mb-1">
                      <h4 className={`font-medium ${
                        repair.status === 'Đã hoàn thành' ? 'text-green-600' :
                        repair.status === 'Đang sửa chữa' ? 'text-orange-600' :
                        'text-yellow-600'
                      }`}>
                        Sửa chữa — {repair.status}
                        <span className="text-xs text-muted-foreground ml-2 font-mono">({repair.reqCode})</span>
                      </h4>
                      <span className="text-xs text-muted-foreground bg-slate-100 px-2 py-1 rounded">{formatDate(repair.requestedDate)}</span>
                   </div>
                   <p className="text-sm text-muted-foreground">{repair.issue}. Đơn vị yêu cầu: {repair.department}</p>
                 </div>
               ))}

            </div>

            {repairs.length === 0 && history.length === 0 && (
              <div className="mt-4 p-4 bg-slate-50 rounded-lg border border-slate-200 text-center">
                <Clock className="w-6 h-6 text-slate-400 mx-auto mb-2" />
                <p className="text-sm text-slate-700 font-medium">Chưa có sự kiện vòng đời được ghi nhận</p>
                <p className="text-xs text-slate-500 mt-1">Hệ thống không tự suy đoán bàn giao, nghiệm thu hay tình trạng từ năm mua.</p>
              </div>
            )}
         </div>
      </div>

      <QRPrintTemplate equipment={equipment} printRef={qrPrintRef} />
    </div>
  );
}
