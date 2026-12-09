import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import api from '../lib/api';
import type { AuthUser, DisposalRequest, Equipment } from '../lib/types';
import { getErrorMessage } from '../lib/errors';
import { isAccountingCustodian, isHcthRole } from '../lib/access';
import { countButton, countInput } from './InventoryCountForms';

type FieldReport = {
  _id: string; department: string; reportedBy: string; equipmentName: string; location: string; quantity: number; reason: string;
  outcome?: string; review?: string; technicalOpinion?: string; disposalIds: Pick<DisposalRequest, '_id' | 'equipmentCode' | 'status'>[];
};

function useDisposalAction() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ path, body, put }: { path: string; body: object; put?: boolean }) =>
      put ? api.put('/api/inventory' + path, body) : api.post('/api/inventory' + path, body),
    onSuccess: async () => {
      await Promise.all(['disposal-observations', 'disposals', 'equipments', 'asset-movements'].map(k => client.invalidateQueries({ queryKey: [k] })));
    },
  });
}
function values(event: FormEvent<HTMLFormElement>) {
  event.preventDefault();
  return Object.fromEntries(Array.from(new FormData(event.currentTarget), ([key, value]) => [key, String(value).trim()]));
}
function Feedback({ action }: { action: ReturnType<typeof useDisposalAction> }) {
  if (action.isError) return <p role="alert" className="text-sm text-red-700">{getErrorMessage(action.error, 'Chưa ghi được hồ sơ.')}</p>;
  return action.isSuccess ? <p role="status" className="text-sm text-emerald-800">Đã ghi nhận.</p> : null;
}
function Review({ report, equipments }: { report: FieldReport; equipments: Equipment[] }) {
  const action = useDisposalAction();
  if (!report.outcome) return <form className="space-y-2" onSubmit={e => {
    const { review, technicalOpinion, outcome } = values(e);
    action.mutate({ path: '/observations/' + report._id + '/review', body: { review, outcome, ...(technicalOpinion && { technicalOpinion }) } });
  }}>
    <label className="block">Kết quả HCTH kiểm tra<textarea name="review" className={countInput} required maxLength={3000} /></label>
    <label className="block">Ý kiến kỹ thuật (nếu đã mời)<input name="technicalOpinion" className={countInput} maxLength={3000} /></label>
    <label className="block">Phương án<select name="outcome" required defaultValue="" className={countInput}>
      <option value="">Chọn phương án</option>{['Tiếp tục dùng', 'Đề nghị sửa chữa', 'Đề nghị điều chuyển', 'Trình thanh lý'].map(v => <option key={v}>{v}</option>)}
    </select></label><button className={countButton} disabled={action.isPending}>Ghi kết luận kiểm tra</button><Feedback action={action} />
  </form>;
  if (report.outcome !== 'Trình thanh lý' || report.disposalIds.length >= report.quantity) return null;
  return <form className="space-y-2" onSubmit={e => {
    const { equipmentId } = values(e);
    action.mutate({ path: '/disposals', body: { observationId: report._id, equipmentId, reason: report.reason, note: report.review } });
  }}>
    <label className="block">Mã đã đối chiếu tại hiện trường<select className={countInput} required defaultValue="" name="equipmentId">
      <option value="">Chọn từng chiếc để trình</option>{equipments.filter(eq => eq.status !== 'Thanh lý' && !report.disposalIds.some(d => [eq.code, eq.legacyCode].includes(d.equipmentCode)))
        .map(eq => <option key={eq.code} value={eq._id}>{eq.code} · {eq.name} · {eq.department}</option>)}
    </select></label><button className={countButton} disabled={action.isPending}>Lập hồ sơ cho chiếc đã chọn</button><Feedback action={action} />
  </form>;
}
export function DisposalFieldPanel({ user, equipments }: { user: AuthUser; equipments: Equipment[] }) {
  const list = useQuery({ queryKey: ['disposal-observations'], queryFn: () => api.get<FieldReport[]>('/api/inventory/observations') });
  const action = useDisposalAction();
  const [open, setOpen] = useState(false);
  return <section className="space-y-3 rounded-xl border bg-card p-4 text-sm">
    <h2 className="text-base font-semibold">Đề nghị xử lý thiết bị hỏng hoặc cũ</h2>
    {['USER', 'MANAGER', 'HCTH'].includes(user.role) && <button className={countButton} aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Thu gọn biểu mẫu' : 'Báo thiết bị từ hiện trường'}</button>}
    {open && <form className="grid gap-2 sm:grid-cols-2" onSubmit={e => {
      const { equipmentName, location, quantity, reason } = values(e);
      action.mutate({ path: '/observations', body: { equipmentName, location, quantity: Number(quantity), reason } }, { onSuccess: () => setOpen(false) });
    }}><label>Tên hoặc dấu hiệu nhận diện<input name="equipmentName" className={countInput} maxLength={300} required /></label>
      <label>Nơi thực thấy<input name="location" className={countInput} maxLength={300} required /></label>
      <label>Số chiếc cần kiểm tra<input type="number" name="quantity" defaultValue="1" min="1" max="10000" step="1" className={countInput} required /></label>
      <label>Tình trạng và lý do đề nghị<textarea name="reason" className={countInput} maxLength={3000} required /></label>
      <button className={countButton} disabled={action.isPending}>Gửi HCTH kiểm tra</button>
    </form>}<Feedback action={action} />
    {list.isError && <button className={countButton} onClick={() => void list.refetch()}>Tải lại đề nghị hiện trường</button>}
    {list.data?.map(r => <details key={r._id} className="rounded border px-3"><summary className="cursor-pointer py-3 font-medium">{r.equipmentName} · {r.quantity} chiếc · {r.outcome ?? 'Chờ HCTH kiểm tra'}</summary>
      <div className="space-y-2 pb-3"><p>{r.location} · {r.department} · {r.reportedBy}</p><p>{r.reason}</p>
        {r.review && <p>HCTH kiểm tra · {r.review}</p>}{r.technicalOpinion && <p>Ý kiến kỹ thuật · {r.technicalOpinion}</p>}
        {r.disposalIds.map(d => <p key={d._id}>{d.equipmentCode} · {d.status}</p>)}
        {isHcthRole(user.role) && <Review report={r} equipments={equipments} />}
      </div></details>)}
  </section>;
}

export function DisposalEvidence({ record, user, canApprove }: { record: DisposalRequest; user: AuthUser; canApprove: boolean }) {
  const action = useDisposalAction();
  const path = '/disposals/' + record._id;
  const canWriteOff = record.status === 'Đã thanh lý' && !record.writeOff?.recordedAt && record.custody?.receivedAt
    && isAccountingCustodian(user) && record.custody.accountingDepartment === user.department;
  return <div className="space-y-2 text-sm">
    {record.inspection?.finding && <p>HCTH kiểm tra · {record.inspection.inspectedBy} · {record.inspection.finding}{record.inspection.technicalOpinion && ' · Kỹ thuật: ' + record.inspection.technicalOpinion}</p>}
    {record.decisionReference && <p>Quyết định · {record.decisionReference}</p>}
    {record.execution?.reference && <p>{record.execution.method} · {record.execution.recipient} · {record.execution.performedOn} · {record.execution.reference}</p>}
    {record.status === 'Đã thanh lý' && <p>{record.writeOff?.reference ? 'Đã ghi giảm · ' + record.writeOff.reference + ' · ' + record.writeOff.effectiveOn : 'Chờ đối chiếu ghi giảm'}</p>}
    {record.status === 'Chờ duyệt' && !record.inspection?.finding && (isHcthRole(user.role) ? <form onSubmit={e => {
      action.mutate({ path: path + '/inspection', body: values(e) });
    }}><label className="block">Kết luận HCTH kiểm tra hiện vật<textarea className={countInput} required name="finding" maxLength={3000} /></label>
      <button className={countButton} disabled={action.isPending}>Xác nhận kết quả kiểm tra</button></form> : <p>Chờ HCTH ghi kết luận kiểm tra hiện vật.</p>)}
    {canApprove && record.status === 'Chờ duyệt' && record.inspection?.finding && <form onSubmit={e => {
      const { decisionReference } = values(e); action.mutate({ path, put: true, body: { status: 'TGĐ phê duyệt', decisionReference } });
    }}><label className="block">Số quyết định phê duyệt<input className={countInput} required name="decisionReference" maxLength={300} /></label>
      <button className={countButton} disabled={action.isPending}>Phê duyệt thanh lý</button></form>}
    {isHcthRole(user.role) && record.status === 'TGĐ phê duyệt' && <form className="grid gap-2 sm:grid-cols-2" onSubmit={e => {
      const execution = values(e); action.mutate({ path, put: true, body: { status: 'Đã thanh lý', execution } });
    }}><label>Hình thức thực hiện<select required defaultValue="" name="method" className={countInput}><option value="">Chọn hình thức</option><option>Bàn giao thu hồi</option><option>Tiêu hủy</option></select></label>
      <label>Ngày thực hiện<input type="date" name="performedOn" required className={countInput} /></label>
      <label>Bên nhận hoặc đơn vị tiêu hủy<input name="recipient" required maxLength={300} className={countInput} /></label>
      <label>Số biên bản thực hiện<input name="reference" required maxLength={300} className={countInput} /></label>
      <button className={countButton} disabled={action.isPending}>Ghi nhận đã thực hiện</button></form>}
    {canWriteOff && <form className="space-y-2" onSubmit={e => {
      action.mutate({ path: path + '/write-off', body: values(e) });
    }}><label className="block">Chứng từ ghi giảm<input name="reference" className={countInput} required maxLength={300} /></label>
      <label className="block">Ngày hiệu lực trên sổ<input name="effectiveOn" type="date" required className={countInput} /></label>
      <button className={countButton} disabled={action.isPending}>Xác nhận đã ghi giảm</button></form>}
    <Feedback action={action} />
  </div>;
}
