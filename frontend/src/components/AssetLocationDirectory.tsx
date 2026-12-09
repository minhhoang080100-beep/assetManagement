import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import api from '../lib/api';
import { getErrorMessage } from '../lib/errors';
import { formatVietnamDateInput } from '../lib/storedDate';
import type { AssetLocation } from '../lib/types';

type Version = Omit<AssetLocation, 'id' | 'label' | 'revision'> & { recordedAt: string; recordedBy: string; reference: string };
type Draft = Omit<AssetLocation, 'label'> & { reference: string };
const path = '/api/equipments/locations/directory';
const fieldClass = 'mt-1 block min-h-11 w-full rounded border px-3 py-2 text-sm';
const actionClass = 'min-h-11 rounded border px-3 text-sm font-medium disabled:opacity-50';
const blankDraft = (): Draft => ({ id: '', site: '', building: '', floor: '', room: '', active: true,
  effectiveOn: formatVietnamDateInput(), revision: 0, reference: '' });

function Directory({ editable }: { editable: boolean }) {
  const client = useQueryClient();
  const [day, setDay] = useState(formatVietnamDateInput());
  const [search, setSearch] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [historyId, setHistoryId] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const rows = useQuery({ queryKey: ['asset-locations', day, 'all'], enabled: Boolean(day),
    queryFn: () => api.get<AssetLocation[]>(path + '?includeInactive=true&on=' + encodeURIComponent(day)) });
  const history = useQuery({ queryKey: ['asset-location-history', historyId], enabled: Boolean(historyId && editable),
    queryFn: () => api.get<{ versions: Version[] }>(path + '/' + encodeURIComponent(historyId) + '/history') });
  const displayed = (rows.data || []).filter(row => (row.id + ' ' + row.label).toLocaleLowerCase('vi').includes(search.trim().toLocaleLowerCase('vi')));
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!draft || busy) return;
    setBusy(true); setError('');
    try {
      const { id, revision, ...fields } = draft;
      if (revision) await api.put(path + '/' + encodeURIComponent(id), { ...fields, expectedRevision: revision });
      else await api.post(path, { ...fields, id });
      setDay(fields.effectiveOn); setDraft(null);
      await Promise.all([client.invalidateQueries({ queryKey: ['asset-locations'] }), client.invalidateQueries({ queryKey: ['asset-location-history'] })]);
    } catch (err) { setError(getErrorMessage(err, 'Không thể lưu địa điểm.')); }
    finally { setBusy(false); }
  }
  return <div className="mt-4 space-y-3 text-sm">
    <div className="flex flex-wrap items-end gap-3">
      <label>Ngày tra cứu<input className={fieldClass} type="date" value={day} onChange={e => setDay(e.target.value)} /></label>
      <label>Tìm địa điểm<input className={fieldClass} value={search} onChange={e => setSearch(e.target.value)} placeholder="Mã, cơ sở hoặc phòng" /></label>
      {editable && !draft && <button className={actionClass} onClick={() => { setDraft(blankDraft()); setError(''); }}>Thêm địa điểm</button>}
    </div>
    {rows.isLoading && <p role="status">Đang tải danh mục địa điểm…</p>}
    {rows.isError && <p role="alert">Chưa tải được danh mục. <button className={actionClass} onClick={() => void rows.refetch()}>Thử lại</button></p>}
    {rows.isSuccess && displayed.length === 0 && <p>Chưa có địa điểm phù hợp tại ngày tra cứu.</p>}
    {displayed.length > 0 && <ul className="max-h-72 divide-y overflow-auto rounded border">
      {displayed.map(row => <li className="flex flex-wrap items-center justify-between gap-2 p-2" key={row.id}><span><strong>{row.id}</strong> · {row.label}
        {!row.active && ' · Ngừng sử dụng'}</span>
        {editable && <span className="flex gap-2"><button className={actionClass} disabled={!!draft} onClick={() => {
          setError(''); setDraft({ id: row.id, site: row.site, building: row.building || '', floor: row.floor || '', room: row.room,
            active: row.active, revision: row.revision, effectiveOn: formatVietnamDateInput(), reference: '' });
        }}>Cập nhật</button><button className={actionClass} onClick={() => setHistoryId(historyId === row.id ? '' : row.id)}>Lịch sử</button></span>}
      </li>)}
    </ul>}
    {historyId && <section className="space-y-2 rounded border p-3"><h3 className="font-medium">Lịch sử địa điểm {historyId}</h3>
      {history.isLoading && <p>Đang tải…</p>}{history.isError && <p role="alert">Không tải được lịch sử. <button className={actionClass} onClick={() => void history.refetch()}>Thử lại</button></p>}
      {history.data?.versions.slice().reverse().map((version, index) => <p key={index}>
        {version.effectiveOn} · {[version.site, version.building, version.floor, version.room].filter(Boolean).join(' / ')}
        {' · '}{version.active ? 'Đang sử dụng' : 'Ngừng sử dụng'} · {version.reference} · {version.recordedBy}
      </p>)}
    </section>}
    {draft && <form onSubmit={save} className="space-y-3 rounded border p-3">
      <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"><legend className="mb-2 font-semibold">{draft.revision ? 'Cập nhật địa điểm ' + draft.id : 'Địa điểm mới'}</legend>
        <label>Mã địa điểm<input className={fieldClass} required maxLength={64} pattern="[A-Z0-9][A-Z0-9._\-]*" value={draft.id} disabled={Boolean(draft.revision)} onChange={e => setDraft({ ...draft, id: e.target.value.toUpperCase() })} /></label>
        {(['site', 'building', 'floor', 'room', 'reference'] as const).map(key => <label key={key}>
          {{ site: 'Cơ sở', building: 'Tòa nhà hoặc khu', floor: 'Tầng', room: 'Phòng, kho hoặc vị trí', reference: 'Căn cứ bổ sung hoặc thay đổi' }[key]}
          <input className={fieldClass} maxLength={key === 'reference' ? 300 : 120} required={['site', 'room', 'reference'].includes(key)}
            value={draft[key] || ''} onChange={e => setDraft({ ...draft, [key]: e.target.value })} />
        </label>)}
        <label>Ngày hiệu lực<input className={fieldClass} required type="date" value={draft.effectiveOn} onChange={e => setDraft({ ...draft, effectiveOn: e.target.value })} /></label>
        <label>Trạng thái<select className={fieldClass} value={draft.active ? 'active' : 'inactive'} onChange={e => setDraft({ ...draft, active: e.target.value === 'active' })}>
          <option value="active">Đang sử dụng</option><option value="inactive">Ngừng sử dụng</option></select></label>
      </fieldset>
      {error && <p role="alert" className="text-red-700">{error}</p>}
      <div className="flex gap-2"><button className={actionClass} disabled={busy}>{busy ? 'Đang lưu…' : 'Lưu địa điểm'}</button>
        <button type="button" className={actionClass} disabled={busy} onClick={() => setDraft(null)}>Hủy</button></div>
    </form>}
  </div>;
}

export default function AssetLocationDirectory({ editable }: { editable: boolean }) {
  const [open, setOpen] = useState(false);
  return <section className="rounded-lg border bg-card p-3">
    <button type="button" aria-expanded={open} className="min-h-11 font-semibold" onClick={() => setOpen(!open)}>
      {open ? 'Thu gọn danh mục địa điểm' : 'Danh mục địa điểm thực tế'}
    </button>
    {open && <Directory editable={editable} />}
  </section>;
}
