import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import api from '../lib/api';
import type { AssetRow, Movement } from '../lib/assetMovements';
import type { AuthUser } from '../lib/types';
import { getErrorMessage } from '../lib/errors';
import { formatStoredDate, formatVietnamDateInput } from '../lib/storedDate';

const field = 'mt-1 min-h-11 w-full rounded-md border bg-background px-3 py-2 text-sm';
const action = 'min-h-11 rounded-md bg-primary px-4 py-2 font-semibold text-primary-foreground disabled:opacity-50';
type Item = { code: string; revision: number; fromDepartment: string };
type BatchRow = { asset: AssetRow; movement: Movement };

function useBatchWrite(onSaved: () => void) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ url, body }: { url: string; body: object }) => api.post<{ count: number }>(url, body),
    onSuccess: async result => {
      toast.success('Đã ghi giao nhận cho ' + result.count + ' thiết bị.');
      onSaved();
      await Promise.all([client.invalidateQueries({ queryKey: ['asset-movements'] }), client.invalidateQueries({ queryKey: ['equipments'] }),
        client.invalidateQueries({ queryKey: ['inventory-condition-drafts', 2026] })]);
    },
    onError: () => { void client.invalidateQueries({ queryKey: ['asset-movements'] }); },
  });
}

function useSelection() {
  const [items, setItems] = useState<Item[]>([]);
  function toggle(asset: AssetRow, fromDepartment: string) {
    setItems(current => current.some(i => i.code === asset.code) ? current.filter(i => i.code !== asset.code)
      : [...current, { code: asset.code, revision: asset.revision, fromDepartment }]);
  }
  return { items, setItems, toggle };
}

function NewBatch({ assets, destinations }: { assets: AssetRow[]; destinations: string[] }) {
  const [purpose, setPurpose] = useState('merger');
  const [department, setDepartment] = useState('');
  const [source, setSource] = useState('');
  const [search, setSearch] = useState('');
  const [date, setDate] = useState(formatVietnamDateInput());
  const [reference, setReference] = useState('');
  const { items, setItems, toggle } = useSelection();
  const save = useBatchWrite(() => { setItems([]); setReference(''); });
  const eligible = assets.filter(asset => asset.department && asset.available.includes('transfer') && asset.department !== department);
  const sources = [...new Set(eligible.map(asset => asset.department!))].sort((a, b) => a.localeCompare(b, 'vi'));
  const needle = search.trim().toLocaleLowerCase('vi');
  const options = eligible.filter(asset => (!source || asset.department === source)
    && (asset.code + ' ' + asset.name).toLocaleLowerCase('vi').includes(needle));
  const selected = new Set(items.map(item => item.code));
  const changed = items.some(item => !eligible.some(asset => asset.code === item.code && asset.revision === item.revision));
  return <details className="rounded-xl border bg-card p-4 text-sm">
    <summary className="cursor-pointer font-semibold">Lập lô điều chuyển hoặc sáp nhập đơn vị</summary>
    <form className="mt-4" onSubmit={e => {
      e.preventDefault();
      save.mutate({ url: '/api/asset-movements/batches/transfers', body: { purpose, toDepartment: department, reference, effectiveOn: date, items } });
    }}><fieldset className="space-y-4" disabled={save.isPending}>
      <div className="grid gap-3 sm:grid-cols-2">
        <label>Lý do bàn giao<select className={field} value={purpose} onChange={e => setPurpose(e.target.value)}>
          <option value="merger">Sáp nhập đơn vị</option><option value="transfer">Điều chuyển thiết bị</option>
        </select></label>
        <label>Đơn vị tiếp nhận<select className={field} required value={department} onChange={e => {
          setDepartment(e.target.value); setSource(''); setItems([]);
        }}><option value="">Chọn đơn vị có tài khoản nhận</option>{destinations.map(d => <option key={d}>{d}</option>)}</select></label>
        <label>Số quyết định hoặc chứng từ đã duyệt<input className={field} required maxLength={250} value={reference} onChange={e => setReference(e.target.value)} /></label>
        <label>Ngày bàn giao có hiệu lực<input className={field} required type="date" max={formatVietnamDateInput()} value={date} onChange={e => setDate(e.target.value)} /></label>
      </div>
      {department && <fieldset className="space-y-3">
        <legend className="font-semibold">Thiết bị bàn giao · Đã chọn {items.length}/100</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <label>Lọc đơn vị giao<select className={field} value={source} onChange={e => setSource(e.target.value)}>
            <option value="">Tất cả đơn vị giao</option>{sources.map(d => <option key={d}>{d}</option>)}</select></label>
          <label>Tìm mã hoặc tên<input className={field} type="search" value={search} onChange={e => setSearch(e.target.value)} /></label>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="min-h-11 rounded-md border px-3" disabled={!options.length || options.filter(asset => !selected.has(asset.code)).length + items.length > 100}
            onClick={() => setItems([...items, ...options.filter(asset => !selected.has(asset.code)).map(asset => ({
              code: asset.code, revision: asset.revision, fromDepartment: asset.department!,
            }))])}>Chọn {options.length} thiết bị đang lọc</button>
          {items.length > 0 && <button type="button" className="min-h-11 rounded-md border px-3" onClick={() => setItems([])}>Bỏ chọn tất cả</button>}
        </div>
        {options.length > 0 ? <div className="max-h-64 overflow-y-auto rounded-md border px-3">{options.map(asset =>
          <label key={asset.code} className="flex min-h-11 items-center gap-2 border-b py-1 last:border-0">
            <input type="checkbox" checked={selected.has(asset.code)} disabled={!selected.has(asset.code) && items.length >= 100}
              onChange={() => toggle(asset, asset.department!)} />{asset.name} · {asset.code} · {asset.department}
          </label>)}</div> : <p>Chưa có thiết bị đủ điều kiện theo bộ lọc.</p>}
      </fieldset>}
      {changed && <p role="alert">Một số thiết bị đã thay đổi. Hãy bỏ chọn và đối chiếu lại danh sách.</p>}
      {save.isError && <p role="alert" className="text-red-800">{getErrorMessage(save.error)}</p>}
      <button className={action} disabled={!items.length || changed || !reference.trim() || !department}>Gửi {items.length} thiết bị cho bên nhận</button>
    </fieldset></form>
  </details>;
}

function BatchReceipt({ batchId, rows }: { batchId: string; rows: BatchRow[] }) {
  const { items, setItems, toggle } = useSelection();
  const save = useBatchWrite(() => setItems([]));
  const sample = rows[0].movement;
  const pending = rows.filter(r => r.movement.status === 'pending');
  const receivable = pending.filter(r => r.movement.receive);
  const selected = new Set(items.map(i => i.code));
  const changed = items.some(item => !receivable.some(row => row.asset.code === item.code && row.asset.revision === item.revision));
  return <details className="mt-3 rounded-lg border p-3">
    <summary className="cursor-pointer font-semibold">{sample.reference} · {sample.toDepartment} · {pending.length}/{rows.length} chiếc chờ nhận</summary>
    <p className="mt-3">{sample.batchPurpose === 'merger' ? 'Sáp nhập' : 'Điều chuyển'} ngày {formatStoredDate(sample.effectiveOn)} · Mã lô {batchId}</p>
    <fieldset className="mt-2 space-y-2" disabled={save.isPending}>
      {receivable.length > 0 && <button className="min-h-11 rounded-md border px-3" onClick={() => setItems(selected.size ? [] :
        receivable.map(({ asset, movement }) => ({ code: asset.code, revision: asset.revision, fromDepartment: movement.fromDepartment })))}>
        {selected.size ? 'Bỏ chọn tất cả' : 'Chọn toàn bộ thiết bị chờ nhận'}
      </button>}
      <ul className="max-h-72 overflow-y-auto divide-y">{rows.map(({ asset, movement }) => <li key={asset.code} className="flex min-h-11 flex-wrap items-center gap-2 py-1">
        {movement.receive && <input type="checkbox" aria-label={'Đã đối chiếu ' + asset.code} checked={selected.has(asset.code)} onChange={() => toggle(asset, movement.fromDepartment)} />}
        <Link className="font-semibold text-primary underline" to={'/movements?code=' + encodeURIComponent(asset.code)}>{asset.name} · {asset.code}</Link>
        <span>{movement.fromDepartment} · {movement.status === 'received' ? 'Đã nhận' : movement.status === 'pending' ? 'Chờ nhận' : 'Đã hủy'}</span>
      </li>)}</ul>
      {changed && <p role="alert">Danh sách đã thay đổi. Hãy bỏ chọn và đối chiếu lại.</p>}
      {save.isError && <p role="alert" className="text-red-800">{getErrorMessage(save.error)}</p>}
      {receivable.length > 0 && <button className={action} disabled={changed || !items.length} onClick={() =>
        save.mutate({ url: '/api/asset-movements/batches/' + encodeURIComponent(batchId) + '/receive', body: { items } })
      }>Xác nhận đã nhận {items.length} thiết bị</button>}
    </fieldset>
  </details>;
}

export default function BatchTransfers({ assets, destinations, user }: { assets: AssetRow[]; destinations: string[]; user: AuthUser }) {
  const byId = new Map<string, BatchRow[]>();
  for (const asset of assets) {
    for (const movement of asset.movements) {
      if (!movement.batchId) continue;
      const group = byId.get(movement.batchId) || [];
      group.push({ asset, movement });
      byId.set(movement.batchId, group);
    }
  }
  return <>
    {user.role === 'HCTH' && <NewBatch assets={assets} destinations={destinations} />}
    {byId.size > 0 && <section className="rounded-xl border bg-card p-4 text-sm">
      <h2 className="font-semibold">Các lô bàn giao trong phạm vi</h2>
      {[...byId.entries()].sort((a, b) => b[1][0].movement.recordedAt.localeCompare(a[1][0].movement.recordedAt))
        .map(([batchId, rows]) => <BatchReceipt key={batchId} batchId={batchId} rows={rows} />)}
    </section>}
  </>;
}
