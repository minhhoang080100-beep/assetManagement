import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import api from '../lib/api';
import { getErrorMessage, getErrorStatus } from '../lib/errors';
import type { Equipment, Repair } from '../lib/types';
import AttachmentLink from './AttachmentLink';

type Proposal = { id: string; expectedProfileRevision: number; observedOn: string; reportedDepartment: string;
  issue: string; requesterName: string; photos: string[] };
const button = 'min-h-11 rounded-md border px-3 text-sm font-medium disabled:opacity-50';
const control = 'mt-1 block min-h-11 w-full rounded-md border bg-background p-2 text-sm';

export default function RepairRecommendationPanel({ asset, operatorName }: { asset: Equipment; operatorName: string }) {
  const client = useQueryClient();
  const key = ['repair-recommendations', asset._id];
  const query = useQuery({ queryKey: key, queryFn: () => api.get<{proposal: Proposal | null; tickets: Repair[]}>(
    '/api/repairs/recommendations/' + asset._id), enabled: Boolean(asset._id) });
  const [draft, setDraft] = useState<Proposal | null>(null);
  const save = useMutation({
    mutationFn: (form: Proposal) => api.post<Repair>('/api/repairs', { equipmentId: asset._id, issue: form.issue.trim(),
      requesterName: form.requesterName.trim(), requestType: 'Sửa chữa', recommendation: { id: form.id, expectedProfileRevision: form.expectedProfileRevision } }),
    onSuccess: async () => {
      await Promise.all([client.invalidateQueries({ queryKey: key }), client.invalidateQueries({ queryKey: ['repairs'] })]);
      setDraft(null);
    },
    onError: error => { if (getErrorStatus(error) === 409) void query.refetch(); },
  });
  if (query.isError) return <p role="alert" className="text-sm">Chưa tải được phiếu từ đề nghị. <button className={button} onClick={() => void query.refetch()}>Thử lại</button></p>;
  if (!query.data) return null;
  const { proposal, tickets } = query.data;
  const available = proposal && !tickets.some(t => t.sourceAssessment?.assessmentId === proposal.id);
  if (!available && !tickets.length && !draft) return null;
  const stale = draft && (!available || draft.id !== proposal?.id || draft.expectedProfileRevision !== proposal?.expectedProfileRevision);
  return <section className="space-y-3 rounded-xl border bg-card p-4 text-sm" aria-label="Xử lý đề nghị sửa chữa">
    <h2 className="text-lg font-semibold">Xử lý đề nghị sửa chữa</h2>
    {available && !draft && <button type="button" className={button} onClick={() => {
      save.reset(); setDraft({ ...proposal, requesterName: proposal.requesterName || operatorName });
    }}>Lập phiếu từ đề nghị</button>}
    {draft && <form className="space-y-3" onSubmit={event => { event.preventDefault(); if (!stale && !save.isPending) save.mutate(draft); }}>
      <p><strong>{asset.code} · {asset.name}</strong> · {draft.reportedDepartment}</p>
      <label className="block">Người yêu cầu<input className={control} required maxLength={200} value={draft.requesterName}
        onChange={e => setDraft({ ...draft, requesterName: e.target.value })} /></label>
      <label className="block">Hiện trạng cần sửa<textarea className={control} rows={3} required maxLength={3000}
        value={draft.issue} onChange={e => setDraft({ ...draft, issue: e.target.value })} /></label>
      {draft.photos.map((path, i) => <AttachmentLink key={path} path={path} label={'Ảnh đánh giá ' + (i + 1)} />)}
      {stale && <p role="alert">Đề nghị đã thay đổi hoặc đã có phiếu. Hãy đóng biểu mẫu để xem thông tin mới.</p>}
      {save.isError && <p role="alert">{getErrorMessage(save.error, 'Chưa lập được phiếu sửa chữa.')}</p>}
      <div className="flex gap-2"><button className={button} disabled={Boolean(stale) || save.isPending || !draft.issue.trim() || !draft.requesterName.trim()}>
        {save.isPending ? 'Đang gửi…' : 'Gửi phiếu sửa chữa'}</button>
        <button type="button" className={button} disabled={save.isPending} onClick={() => setDraft(null)}>Đóng</button></div>
    </form>}
    {tickets.map(ticket => <div key={ticket._id} className="space-y-1 border-t pt-2">
      <p>{ticket.archivedAt ? <strong>{ticket.reqCode} · Đã lưu trữ</strong> :
        <Link className="font-semibold text-primary underline" to={'/maintenance?ticket=' + encodeURIComponent(ticket.reqCode)}>{ticket.reqCode}</Link>} · {ticket.status}</p>
      <p>Đầu mối xử lý · {ticket.assignedTo || ticket.performedBy || 'Chưa phân công'}</p>
      {ticket.solution && <p>Kết quả · {ticket.solution}</p>}
      {ticket.rejectionReason && <p>Lý do từ chối · {ticket.rejectionReason}</p>}
    </div>)}
  </section>;
}
