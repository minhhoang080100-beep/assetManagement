import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import api from '../lib/api';
import { getErrorMessage } from '../lib/errors';
import { reconciliationUrl, viMoment, type Reconciliation } from '../lib/campaignReconciliation';
import { countButton, countInput } from './InventoryCountForms';

export default function CampaignReconciliationPanel({ id, editable }: { id: string; editable: boolean }) {
  const [open, setOpen] = useState(false);
  return <details className="rounded-lg border px-3 text-sm" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary className="cursor-pointer py-3 font-semibold">Đối chiếu biến động giữa hai lần đếm</summary>
    {open && <ReconciliationBody id={id} editable={editable} />}
  </details>;
}

function ReconciliationBody({ id, editable }: { id: string; editable: boolean }) {
  const client = useQueryClient();
  const url = reconciliationUrl(id);
  const key = ['campaign-reconciliation', id];
  const query = useQuery({ queryKey: key, queryFn: () => api.get<Reconciliation>(url), staleTime: 0 });
  const [notice, setNotice] = useState('');
  const [caseKey, setCaseKey] = useState('');
  const [reason, setReason] = useState('');
  const [cancelId, setCancelId] = useState('');
  const [cancelReason, setCancelReason] = useState('');
  const [source, setSource] = useState(''), [destination, setDestination] = useState('');
  const [reference, setReference] = useState(''), [line, setLine] = useState('');
  const [quantity, setQuantity] = useState(''), [evidence, setEvidence] = useState('');
  const [moved, setMoved] = useState(''), [fromTime, setFromTime] = useState(''), [toTime, setToTime] = useState('');
  const [arrived, setArrived] = useState('');
  const write = useMutation({
    mutationFn: ({ path, body }: { path: string; body: object }) => api.post<Reconciliation>(url + path, { ...body, revision: query.data?.revision }),
    onSuccess: result => { client.setQueryData(key, result); setNotice(''); setReason(''); setCancelId(''); setCancelReason('');
      setReference(''); setLine(''); setQuantity(''); setEvidence('');
      void client.invalidateQueries({ queryKey: ['inventory-campaigns'] }); },
    onError: () => { void query.refetch(); },
  });
  if (query.isError) return <button type="button" className={countButton} onClick={() => void query.refetch()}>Tải lại biến động</button>;
  if (!query.data) return <p role="status">Đang tải biến động…</p>;
  const data = query.data;
  const active = data.cases.find(c => c.key === caseKey);
  const entries = data.entries.filter(r => r.caseKey === caseKey);
  const hasAdjustment = entries.some(r => !r.voidedAt);
  const showOption = (p: Reconciliation['options'][number]) => p.location + ' · ' + p.name + (p.specs ? ' · ' + p.specs : '') + ' · Đếm ' + p.raw;
  const utc = (local: string) => new Date(local + '+07:00').toISOString();
  return <fieldset disabled={write.isPending} className="space-y-3 pb-3">
    <p>Mốc đối chiếu {viMoment(data.cutoff)}. Bảng CL giữ số đã ký tại phòng. Phụ lục ghi riêng số quy về mốc cho các dòng có chứng từ.</p>
    {data.late.length > 0 && <div className="rounded-md border p-3"><strong>Chứng từ đến sau khi chốt, chờ lập hồ sơ bổ sung</strong>
      {data.late.map((row, index) => <p key={index}>{row.reference} · {row.equipmentCode} · {row.fromDepartment} → {row.toDepartment} · {viMoment(row.receivedAt)}</p>)}
    </div>}
    {editable && <form className="flex flex-wrap items-end gap-2" onSubmit={e => { e.preventDefault(); write.mutate({ path: '/notices', body: { description: notice.trim() } }); }}>
      <label className="min-w-52 flex-1">Báo biến động phát hiện tại phòng<input className={countInput} required maxLength={1000} value={notice} onChange={e => setNotice(e.target.value)} placeholder="Địa điểm, tên sản phẩm, phiếu giao nếu biết" /></label>
      <button className={countButton} disabled={!notice.trim()}>Thêm việc đối chiếu</button>
    </form>}
    {data.cases.length > 0 ? <label className="block">Biến động cần tra cứu<select className={countInput} value={caseKey} onChange={e => { setCaseKey(e.target.value); setReason(''); }}>
      <option value="">Chọn biến động ({data.cases.filter(c => !c.review).length} chờ đối chiếu)</option>
      {data.cases.map(c => <option key={c.key} value={c.key}>{c.review ? 'Đã rà soát' : 'Chờ xử lý'} · {c.description}</option>)}
    </select></label> : <p>Chưa có biến động được báo hoặc phiếu giao nhận liên quan được phát hiện trong kỳ.</p>}
    {active && <section className="space-y-3">
      {active.review && <p>HCTH đã đối chiếu · {active.review.actor} · {viMoment(active.review.at)} · {active.review.evidence}</p>}
      {entries.map(entry => <div key={entry._id} className="rounded-md border p-2">
        <strong>{entry.reference} · Dòng {entry.line} · {entry.quantity} {entry.source.name}</strong>
        <p>{entry.source.location} → {entry.destination.location} · Giao {viMoment(entry.movedAt)} · Nhận {viMoment(entry.arrivedAt || entry.movedAt)} · {entry.evidence}</p>
        {!!entry.inTransitAtCutoff && <p>Đang vận chuyển tại mốc · {entry.inTransitAtCutoff} chiếc</p>}
        {entry.voidedAt ? <p>Đã hủy · {entry.voidReason}</p> : editable && <button type="button" className={countButton} onClick={() => setCancelId(entry._id)}>Hủy điều chỉnh</button>}
      </div>)}
      {editable && cancelId && <form onSubmit={e => { e.preventDefault(); write.mutate({ path: '/entries/' + cancelId + '/void', body: { reason: cancelReason } }); }}>
        <label>Lý do hủy điều chỉnh<input required className={countInput} maxLength={1500} value={cancelReason} onChange={e => setCancelReason(e.target.value)} /></label>
        <button className={countButton}>Ghi lý do và hủy</button>
      </form>}
      {editable && data.options.length >= 2 && <details className="rounded-md border px-3">
        <summary className="cursor-pointer py-3">Lập dòng điều chỉnh theo chứng từ</summary>
        <form className="grid gap-3 pb-3 sm:grid-cols-2" onSubmit={e => {
          e.preventDefault(); write.mutate({ path: '/entries', body: { caseKey, reference, line, evidence, quantity: Number(quantity), movedAt: utc(moved), arrivedAt: utc(arrived),
            source: { key: source, countedAt: utc(fromTime) }, destination: { key: destination, countedAt: utc(toTime) } } });
        }}>
          <label>Phòng giao và dòng thực đếm<select required className={countInput} value={source} onChange={e => setSource(e.target.value)}><option value="">Chọn dòng đã ký</option>{data.options.map(p => <option key={p.key} value={p.key}>{showOption(p)}</option>)}</select></label>
          <label>Phòng nhận và dòng thực đếm<select required className={countInput} value={destination} onChange={e => setDestination(e.target.value)}><option value="">Chọn dòng đã ký</option>{data.options.filter(p => p.key !== source).map(p => <option key={p.key} value={p.key}>{showOption(p)}</option>)}</select></label>
          <label>Số chứng từ<input required className={countInput} maxLength={300} value={reference} onChange={e => setReference(e.target.value)} /></label>
          <label>Dòng hoặc mục trên chứng từ<input required className={countInput} maxLength={300} value={line} onChange={e => setLine(e.target.value)} /></label>
          <label>Số lượng đã giao<input required type="number" min="1" step="1" className={countInput} value={quantity} onChange={e => setQuantity(e.target.value)} /></label>
          <label>Giờ giao thực tế (giờ Việt Nam)<input required type="datetime-local" step="1" className={countInput} value={moved} onChange={e => setMoved(e.target.value)} /></label>
          <label>Giờ nhận thực tế (giờ Việt Nam)<input required type="datetime-local" step="1" min={moved} className={countInput} value={arrived} onChange={e => setArrived(e.target.value)} /></label>
          <label>Giờ thực đếm ở phòng giao<input required type="datetime-local" step="1" className={countInput} value={fromTime} onChange={e => setFromTime(e.target.value)} /></label>
          <label>Giờ thực đếm ở phòng nhận<input required type="datetime-local" step="1" className={countInput} value={toTime} onChange={e => setToTime(e.target.value)} /></label>
          <label className="sm:col-span-2">Căn cứ xác minh số lượng và thời điểm<input required className={countInput} maxLength={1500} value={evidence} onChange={e => setEvidence(e.target.value)} /></label>
          <button className={countButton}>Tính và lưu điều chỉnh</button>
        </form>
      </details>}
      {editable && data.allSigned && <form onSubmit={e => { e.preventDefault(); write.mutate({ path: '/reviews', body: { caseKey, outcome: hasAdjustment ? 'adjusted' : 'unaffected', evidence: reason } }); }}>
        <label>{hasAdjustment ? 'Căn cứ xác nhận đã đối chiếu đủ phạm vi phiếu' : 'Căn cứ xác nhận biến động không ảnh hưởng số quy về mốc'}<input required className={countInput} maxLength={1500} value={reason} onChange={e => setReason(e.target.value)} /></label>
        <button className={countButton} disabled={!reason.trim()}>Xác nhận kết luận</button>
      </form>}
    </section>}
    {data.totals.length > 0 && <section className="space-y-2"><h4 className="font-semibold">Các dòng đã quy về mốc theo chứng từ</h4>
      {data.totals.map(t => <p key={t.key}>{t.location} · {t.name} {t.specs} · Số đã ký {t.raw} · Điều chỉnh {t.delta > 0 ? '+' : ''}{t.delta} · Tại mốc {t.atCutoff}</p>)}
    </section>}
    {write.isError && <p role="alert" className="text-red-800">{getErrorMessage(write.error)}</p>}
  </fieldset>;
}
