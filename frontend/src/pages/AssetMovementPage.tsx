import { useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import api from '../lib/api';
import type { AuthUser } from '../lib/types';
import { type Kind, type Movement, type AssetRow } from '../lib/assetMovements';
import BatchTransfers from '../components/BatchTransfers';
import { formatStoredDate, formatVietnamDateInput } from '../lib/storedDate';
import { getErrorMessage } from '../lib/errors';
import QueryErrorState from '../components/QueryErrorState';

const kindLabels = { loan: 'Cho mượn', return: 'Trả thiết bị', transfer: 'Điều chuyển' };
const statusLabels = { pending: 'Chờ bên nhận xác nhận', received: 'Đã nhận', cancelled: 'Đã hủy hoặc từ chối' };
type Write = (endpoint: string, data: object) => void;
const field = 'mt-1 w-full min-h-11 rounded-md border bg-background px-3 py-2 text-sm';
const button = 'min-h-11 rounded-md border bg-background px-4 py-2 text-sm font-semibold hover:bg-muted disabled:opacity-50';
const primary = 'min-h-11 rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50';

function NewMovement({ asset, write, busy, destinations }: { asset: AssetRow; write: Write; busy: boolean; destinations: string[] }) {
  const [kind, setKind] = useState<Kind>(asset.available[0]);
  const [date, setDate] = useState(formatVietnamDateInput());
  const [due, setDue] = useState('');
  const [department, setDepartment] = useState('');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');

  function submit(event: FormEvent) {
    event.preventDefault();
    write('/api/asset-movements/' + encodeURIComponent(asset.code), {
      revision: asset.revision, kind, effectiveOn: date, reference: reference.trim(), note: note.trim(),
      ...(kind !== 'return' && { toDepartment: department }), ...(kind === 'loan' && due && { dueOn: due }),
    });
  }
  return (
    <form onSubmit={submit} className="space-y-4 border-t pt-4">
      <h3 className="font-semibold">Lập phiếu giao nhận</h3>
      <fieldset disabled={busy} className="grid gap-4 sm:grid-cols-2">
        <label>Nghiệp vụ<select className={field} value={kind} onChange={e => setKind(e.target.value as Kind)}>
          {asset.available.map(value => <option key={value} value={value}>{kindLabels[value]}</option>)}
        </select></label>
        {kind === 'return'
          ? <p>Bên nhận lại<strong className="mt-2 block">{asset.department}</strong></p>
          : <label>Đơn vị nhận<select className={field} required value={department} onChange={e => setDepartment(e.target.value)}>
            <option value="">Chọn đơn vị</option>
            {destinations.filter(d => d !== asset.holder).map(d => <option key={d}>{d}</option>)}
          </select></label>}
        <label>Ngày giao thực tế<input className={field} type="date" max={formatVietnamDateInput()} required value={date} onChange={e => setDate(e.target.value)} /></label>
        {kind === 'loan' && <label>Hạn trả nếu có<input className={field} type="date" min={date} value={due} onChange={e => setDue(e.target.value)} /></label>}
        <label className="sm:col-span-2">{kind === 'transfer' ? 'Số quyết định hoặc chứng từ điều chuyển đã duyệt' : 'Số phiếu hoặc căn cứ giao nhận'}
          <input className={field} maxLength={250} required value={reference} onChange={e => setReference(e.target.value)} />
        </label>
        <label className="sm:col-span-2">Ghi chú nếu có<textarea className={field} maxLength={1000} value={note} onChange={e => setNote(e.target.value)} /></label>
        <div><button className={primary} disabled={!reference.trim()}>Gửi bên nhận xác nhận</button></div>
      </fieldset>
    </form>
  );
}

function MovementEntry({ row, asset, write, busy }: { row: Movement; asset: AssetRow; write: Write; busy: boolean }) {
  const [decision, setDecision] = useState<'receive' | 'cancel' | null>(null);
  const [note, setNote] = useState('');
  const endpoint = '/api/asset-movements/' + encodeURIComponent(asset.code) + '/' + row._id + '/decision';
  return <li className="space-y-2 rounded-lg border p-4">
    <p className="font-semibold">{kindLabels[row.kind]} · {row.reference}</p>
    {row.batchId && <p>{row.batchPurpose === 'merger' ? 'Sáp nhập đơn vị' : 'Điều chuyển theo lô'} · Mã lô {row.batchId}</p>}
    <p>{row.fromDepartment} → {row.toDepartment}</p>
    <p>Ngày giao {formatStoredDate(row.effectiveOn)}{row.dueOn && ' · Hạn trả ' + formatStoredDate(row.dueOn)}</p>
    <p>{statusLabels[row.status]} · {row.createdBy.username} lập ngày {formatStoredDate(row.recordedAt)}</p>
    {row.note && <p className="whitespace-pre-wrap">{row.note}</p>}
    {row.decidedBy && <p>{row.decidedBy.username} ({row.decidedBy.department}) xác nhận ngày {formatStoredDate(row.decidedAt)}{row.decisionNote && ' · ' + row.decisionNote}</p>}
    {(row.receive || row.cancel) && !decision && <div className="flex flex-wrap gap-2">
      {row.receive && <button type="button" className={primary} disabled={busy} onClick={() => setDecision('receive')}>Xác nhận đã nhận</button>}
      {row.cancel && <button type="button" className={button} disabled={busy} onClick={() => setDecision('cancel')}>Hủy hoặc từ chối</button>}
    </div>}
    {decision && row.status === 'pending' && <form className="space-y-3" onSubmit={event => {
      event.preventDefault();
      write(endpoint, { revision: asset.revision, decision, note: note.trim() });
    }}>
      <label className="block">{decision === 'cancel' ? 'Lý do hủy hoặc từ chối' : 'Ghi chú nhận bàn giao nếu có'}
        <input className={field} required={decision === 'cancel'} maxLength={1000} value={note} onChange={e => setNote(e.target.value)} />
      </label>
      <div className="flex flex-wrap gap-2">
        <button className={primary} disabled={busy || (decision === 'cancel' && !note.trim())}>{decision === 'receive' ? 'Lưu xác nhận nhận' : 'Ghi nhận lý do và hủy phiếu'}</button>
        <button className={button} type="button" disabled={busy} onClick={() => setDecision(null)}>Quay lại</button>
      </div>
    </form>}
  </li>;
}

type PriorCustody = { department: string; holder: string; effectiveOn: string; reference: string; decidedAt: string };

function AsOfCustody({ code, user }: { code: string; user: AuthUser }) {
  const [date, setDate] = useState('');
  const query = useQuery({
    queryKey: ['asset-movements', user.username, user.department, user.role, code, date],
    queryFn: () => api.get<{ custody: PriorCustody | null }>('/api/asset-movements/' + encodeURIComponent(code) + '/as-of?date=' + encodeURIComponent(date)),
    enabled: Boolean(date),
  });
  const prior = query.data?.custody;
  return <div className="space-y-2 border-t pt-4">
    <label className="block max-w-xs font-medium">Tra cứu bên giữ theo ngày
      <input type="date" className={field} max={formatVietnamDateInput()} value={date} onChange={e => setDate(e.target.value)} />
    </label>
    {date && <div aria-live="polite">
      {query.isError ? <p role="alert">{getErrorMessage(query.error)}</p>
        : query.isPending ? <p>Đang tra cứu…</p>
        : prior ? <div className="space-y-1"><p>Đơn vị quản lý tại ngày chọn · <strong>{prior.department}</strong></p>
          <p>Đơn vị giữ tại ngày chọn · <strong>{prior.holder}</strong></p>
          <p>Phiếu {prior.reference} · Ngày giao {formatStoredDate(prior.effectiveOn)} · Xác nhận ngày {formatStoredDate(prior.decidedAt)}</p></div>
        : <p>Chưa có phiếu đã xác nhận trong phạm vi tra cứu để xác định bên giữ tại ngày này.</p>}
    </div>}
  </div>;
}

export default function AssetMovementPage({ user }: { user: AuthUser }) {
  const [params, setParams] = useSearchParams();
  const selectedCode = params.get('code') || '';
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const client = useQueryClient();
  const key = ['asset-movements', user.username, user.department, user.role];
  const query = useQuery({ queryKey: key, queryFn: () => api.get<AssetRow[]>('/api/asset-movements') });
  const destinations = useQuery({ queryKey: [...key, 'destinations'], queryFn: () => api.get<string[]>('/api/asset-movements/destinations') });
  const change = useMutation({
    mutationFn: ({ endpoint, data }: { endpoint: string; data: object }) => api.post<AssetRow>(endpoint, data),
    onSuccess: async (updated) => {
      client.setQueryData<AssetRow[]>(key, current => current?.map(asset => asset.code === updated.code ? updated : asset));
      toast.success('Đã lưu phiếu giao nhận.');
      await Promise.all([client.invalidateQueries({ queryKey: ['asset-movements'] }), client.invalidateQueries({ queryKey: ['equipments'] }),
        client.invalidateQueries({ queryKey: ['inventory-condition-drafts', 2026] })]);
    },
    onError: () => { void query.refetch(); },
  });
  const write: Write = (endpoint, data) => change.mutate({ endpoint, data });
  if (query.isError) return <QueryErrorState message={getErrorMessage(query.error)} onRetry={() => { void query.refetch(); }} isRetrying={query.isFetching} />;
  if (!query.data) return <p role="status">Đang tải danh sách giao nhận…</p>;
  const assets = query.data;
  const selected = assets.find(asset => [asset.code, asset.legacyCode].includes(selectedCode));
  const lookup = search.trim().toLocaleLowerCase('vi');
  const options = assets.filter(asset => [asset.code, asset.legacyCode, asset.importedCode, asset.name, asset.department, asset.holder].some(s => s?.toLocaleLowerCase('vi').includes(lookup))
    && (filter === 'all' || (filter === 'late' && asset.overdue) || (filter === 'loans' && asset.onLoan)
      || (filter === 'pending' && asset.movements.some(m => m.status === 'pending'))));
  return <div className="space-y-5">
    <h1 className="text-2xl font-bold">Giao nhận thiết bị</h1>
    {destinations.isError && <QueryErrorState message="Không thể tải các đơn vị có tài khoản nhận bàn giao." onRetry={() => { void destinations.refetch(); }} />}
    <BatchTransfers assets={assets} destinations={destinations.data || []} user={user} />
    <div className="grid gap-4 rounded-xl border bg-card p-4 sm:grid-cols-2">
      <label>Tìm thiết bị hoặc đơn vị<input className={field} type="search" value={search} onChange={e => setSearch(e.target.value)} /></label>
      <label>Trạng thái<select className={field} value={filter} onChange={e => setFilter(e.target.value)}>
        <option value="all">Tất cả thiết bị trong phạm vi</option><option value="pending">Có phiếu chờ xác nhận</option>
        <option value="loans">Đang cho mượn</option><option value="late">Quá hạn trả</option>
      </select></label>
      <label className="sm:col-span-2">Chọn thiết bị ({options.length})<select className={field} value={selectedCode} disabled={change.isPending} onChange={e => {
        change.reset(); setParams(e.target.value ? { code: e.target.value } : {});
      }}>
        <option value="">Chọn theo tên và mã</option>
        {selected && !options.includes(selected) && <option value={selected.code}>{selected.name} · {selected.code} (đang mở)</option>}
        {options.map(a => <option value={a.code} key={a.code}>{a.name} · {a.code}{a.overdue ? ' · Quá hạn' : ''}</option>)}
      </select></label>
    </div>
    {selectedCode && !selected && <p role="status">Không tìm thấy thiết bị trong phạm vi giao nhận của tài khoản.</p>}
    {change.isError && <p role="alert" className="rounded-md border border-red-300 bg-red-50 p-3 text-red-900">{getErrorMessage(change.error)}</p>}
    {selected && <section className="space-y-4 rounded-xl border bg-card p-4 text-sm" key={selected.code}>
      <h2 className="text-lg font-semibold">{selected.name} · {selected.code}</h2>
      {selected.department && <dl className="grid gap-3 sm:grid-cols-2">
        <div><dt className="text-muted-foreground">Đơn vị quản lý trên sổ</dt><dd className="font-medium">{selected.department}</dd></div>
        <div><dt className="text-muted-foreground">Đơn vị giữ theo lần nhận gần nhất</dt><dd className="font-medium">{selected.holderConfirmed ? selected.holder : 'Chưa có phiếu xác nhận'}</dd></div>
      </dl>}
      {selected.dueOn && <p className={selected.overdue ? 'font-medium text-red-800' : ''}>{selected.overdue ? 'Quá hạn trả từ ' : 'Hạn trả '}{formatStoredDate(selected.dueOn)}</p>}
      {selected.available.length > 0 && <NewMovement key={selected.revision} asset={selected} write={write} busy={change.isPending} destinations={destinations.data || []} />}
      <AsOfCustody code={selected.code} user={user} />
      <h3 className="border-t pt-4 font-semibold">Lịch sử giao nhận</h3>
      {selected.movements.length ? <ol className="space-y-3">{[...selected.movements].reverse().map(row =>
        <MovementEntry key={row._id} row={row} asset={selected} write={write} busy={change.isPending} />
      )}</ol> : <p>Chưa có phiếu giao nhận trong phạm vi tra cứu.</p>}
    </section>}
  </div>;
}
