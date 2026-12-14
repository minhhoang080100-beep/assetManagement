import { Fragment, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import api from '../lib/api';
import { getErrorMessage, getErrorStatus } from '../lib/errors';
import { getDepartmentSite, siteNames, type AssetSite } from '../lib/assetSites';

type Site = 'CL' | 'BT';
type Draft = {
  _id: string; site: Site; department: string; code: string; name: string;
  previousPercent: number | null; suggestedPercent: number | null; sourcePercent: number | null;
  basis: 'purchased' | 'individual' | 'group' | 'unresolved';
  sourceRef: string; source2026Ref?: string; note: string; needsReview: boolean; holdSuggestion?: boolean;
  manualPercent?: number | null; omitPercent?: boolean; reviewNote?: string; revision: number;
  equipmentId: string; currentDepartment?: string | null; currentName?: string | null; currentCode?: string | null;
  currentBasis?: Draft['basis'] | null; currentSuggestedPercent?: number | null;
  borrowedBy?: string | null; observedLocation?: string | null; fromTransfer?: boolean; retired?: boolean;
};
type Exception = { _id: string; site: Site; sourceRef: string; name: string; note: string };
type Response = { records: Draft[]; exceptions: Exception[] };
type Edit = { percent: number | null; omitPercent: boolean; note: string; expectedRevision: number };
const endpoint = '/api/inventory/conditions/2026';
const queryKey = ['inventory-condition-drafts', 2026];
const button = 'inline-flex min-h-11 items-center justify-center rounded-md border bg-background px-3 text-sm font-medium hover:bg-accent disabled:opacity-50';
const input = 'mt-1 block min-h-11 w-full rounded-md border bg-background px-3 text-sm';
const num = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 4 });
const show = (value: number | null | undefined) => value == null ? '—' : num.format(value) + '%';
const toKey = (s: string) => s.toLocaleLowerCase('vi').normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'd').trim();
const estimate = (row: Draft) => row.currentSuggestedPercent === undefined ? row.suggestedPercent : row.currentSuggestedPercent;
const basisNow = (row: Draft) => row.currentBasis === undefined ? row.basis : row.currentBasis;
const owner = (row: Draft) => row.currentDepartment === undefined ? row.department : row.currentDepartment;
const baseline = (row: Draft) => row.sourcePercent ?? (row.holdSuggestion ? null : estimate(row));
const effective = (row: Draft) => row.omitPercent ? null : row.manualPercent ?? baseline(row);

function Editor({ row, close }: { row: Draft; close: () => void }) {
  const client = useQueryClient();
  const [mode, setMode] = useState(row.omitPercent ? 'omit' : row.manualPercent != null ? 'manual' : 'source');
  const [amount, setAmount] = useState(row.manualPercent == null ? '' : String(row.manualPercent));
  const [note, setNote] = useState(row.reviewNote ?? '');
  const [revision] = useState(row.revision);
  const save = useMutation({
    mutationFn: (payload: Edit) => api.put<Draft, Edit>(endpoint + '/' + row._id
      + (row.fromTransfer ? '?receivedEquipment=' + encodeURIComponent(row.equipmentId) : ''), payload),
    onSuccess: updated => {
      client.setQueryData<Response>(queryKey, data => data && ({
        ...data, records: data.records.map(item => item._id === updated._id ? updated : item),
      }));
      close();
      void client.invalidateQueries({ queryKey });
      void client.invalidateQueries({ queryKey: ['equipments'] });
    },
    onError: error => {
      if (getErrorStatus(error) === 409) {
        void client.invalidateQueries({ queryKey });
        void client.invalidateQueries({ queryKey: ['equipments'] });
      }
    },
  });
  const conflict = getErrorStatus(save.error) === 409 || revision !== row.revision;
  return <form className="space-y-3 rounded-md border bg-background p-3" onSubmit={e => {
    e.preventDefault();
    if (save.isPending || conflict) return;
    save.mutate({ percent: mode === 'manual' ? Number(amount) : null, omitPercent: mode === 'omit', note: note.trim(), expectedRevision: revision });
  }}>
    <strong>Điều chỉnh · {row.name}</strong>
    <div className="grid gap-3 sm:grid-cols-2">
      <label>Cách ghi nhận<select className={input} value={mode} onChange={e => setMode(e.target.value)}>
        <option value="source">Dùng tỷ lệ ban đầu ({show(baseline(row))})</option>
        <option value="manual">Nhập tỷ lệ điều chỉnh</option>
        <option value="omit">Để trống tỷ lệ do có ngoại lệ</option>
      </select></label>
      {mode === 'manual' && <label>Tỷ lệ 2026 (%)<input className={input} type="number" min="0" max="100" step="any"
        required value={amount} onChange={e => setAmount(e.target.value)} /></label>}
    </div>
    <label className="block">Ghi chú điều chỉnh{mode === 'omit' && ' (bắt buộc)'}
      <textarea className={input + ' py-2'} rows={2} maxLength={1000} required={mode === 'omit'} value={note} onChange={e => setNote(e.target.value)} />
    </label>
    {conflict ? <p role="alert">Dòng này vừa thay đổi. Hãy đóng phần sửa rồi mở lại để xem số mới.</p>
      : save.isError && <p role="alert">{getErrorMessage(save.error, 'Chưa lưu được điều chỉnh.')}</p>}
    <div className="flex gap-2"><button className={button} disabled={save.isPending || conflict || (mode === 'omit' && !note.trim())}>
      {save.isPending ? 'Đang lưu…' : 'Lưu điều chỉnh'}</button>
      <button type="button" className={button} disabled={save.isPending} onClick={close}>Đóng</button></div>
  </form>;
}

export default function InventoryConditionDrafts({ editable, site }: { editable: boolean; site: AssetSite | null }) {
  const [open, setOpen] = useState(site !== null);
  return <details open={open} className="rounded-xl border bg-card px-4" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary className="min-h-11 cursor-pointer py-3 font-semibold">Tình trạng thiết bị năm 2026 · {site ? siteNames[site] : 'Bến Thủy và Cửa Lò'}</summary>
    {open && <ConditionTable site={site} editable={editable} />}
  </details>;
}

function ConditionTable({ editable, site }: { editable: boolean; site: AssetSite | null }) {
  const [department, setDepartment] = useState('');
  const [term, setTerm] = useState('');
  const [reviewFilter, setReviewFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<string | null>(null);
  const query = useQuery({ queryKey, queryFn: () => api.get<Response>(endpoint) });
  const siteRecords = (query.data?.records ?? []).filter(row => !site || getDepartmentSite(owner(row)) === site);
  const departments = [...new Set(siteRecords.map(owner).filter((d): d is string => Boolean(d)))].sort((a, b) => a.localeCompare(b, 'vi'));
  const search = toKey(term);
  const rows = siteRecords.filter(row => (!department || owner(row) === department)
    && (reviewFilter !== 'waiting' || (effective(row) == null && !row.omitPercent))
    && (reviewFilter !== 'notes' || row.needsReview)
    && (reviewFilter !== 'updated' || row.revision > 0)
    && (!search || toKey([row.currentName, row.currentCode, owner(row), row.borrowedBy, row.observedLocation, row.name, row.code, row.department,
      row.sourceRef, row.source2026Ref, row.note, row.reviewNote].filter(Boolean).join(' ')).includes(search)));
  const exceptions = (query.data?.exceptions ?? []).filter(row => (!site || row.site === site)
    && (!search || toKey([row.name, row.sourceRef, row.note].join(' ')).includes(search)));
  const pages = Math.max(1, Math.ceil(rows.length / 20));
  const currentPage = Math.min(page, pages);
  if (query.isSuccess && site && site !== 'CL' && site !== 'BT' && !siteRecords.length) {
    return <p className="pb-4 text-sm">Chưa có thiết bị thuộc bảng tỷ lệ 2026 của Bến Thủy và Cửa Lò do {siteNames[site]} quản lý.</p>;
  }
  return <div className="space-y-4 pb-4 text-sm">
      <p className="text-muted-foreground">Thiết bị mua năm 2026 được điền 100%. Với thiết bị cũ chưa có tỷ lệ 2026, mức dự kiến bằng tỷ lệ 2025 trừ 10 điểm phần trăm, thấp nhất là 0%.</p>
      {query.isLoading && <p role="status">Đang tải bảng rà soát…</p>}
      {query.isError ? <div role="alert">Chưa tải được bảng rà soát. <button type="button" className={button} onClick={() => void query.refetch()}>Thử lại</button></div>
        : query.data && <>
        <div className="grid gap-3 sm:grid-cols-2">
          <label>Đơn vị đang quản lý<select className={input} value={department} onChange={e => { setDepartment(e.target.value); setPage(1); }}>
            <option value="">Tất cả phòng, đơn vị</option>{departments.map(d => <option key={d}>{d}</option>)}
          </select></label>
          <label>Tìm thiết bị, mã hoặc ghi chú<input className={input} type="search" value={term} onChange={e => { setTerm(e.target.value); setPage(1); }} /></label>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong>{num.format(rows.length)} thiết bị</strong>
          <label className="flex flex-wrap items-center gap-2">Lọc rà soát
            <select className="min-h-11 rounded-md border bg-background px-3" value={reviewFilter}
              onChange={e => { setReviewFilter(e.target.value); setPage(1); }}>
              <option value="all">Tất cả thiết bị</option><option value="waiting">Chưa có tỷ lệ</option>
              <option value="notes">Có lưu ý từ nguồn</option><option value="updated">HCTH đã cập nhật</option>
            </select>
          </label>
        </div>
        {rows.length === 0 && <p role="status">Không có thiết bị phù hợp với bộ lọc.</p>}
        {rows.length > 0 && <div role="region" aria-label="Bảng rà soát tình trạng" tabIndex={0} className="overflow-x-auto rounded-md border">
          <table className="w-full min-w-[520px] text-left text-sm">
            <thead className="bg-muted"><tr>{['Thiết bị', 'Tỷ lệ 2025', 'Tỷ lệ 2026', ...(editable ? ['Thao tác'] : [])].map(v => <th key={v} scope="col" className="px-3 py-2">{v}</th>)}</tr></thead>
            <tbody>{rows.slice((currentPage - 1) * 20, currentPage * 20).map(row => <Fragment key={row._id}>
              <tr className="border-t align-top">
                <td className="max-w-sm px-3 py-2">{row.currentCode === null ? <strong>{row.name}</strong> :
                  <Link to={'/equipment/' + encodeURIComponent(row.currentCode ?? row.code)} className="font-semibold text-primary underline underline-offset-2">{row.currentName ?? row.name}</Link>}
                  <div className="text-xs text-muted-foreground">{row.currentCode ?? row.code} · {owner(row) ? 'Đơn vị quản lý: ' + owner(row) : 'Chưa xác định đơn vị hiện tại'}{row.retired && ' · Đã ngừng quản lý'}</div>
                  {row.department !== owner(row) && <p className="text-xs">Đơn vị ghi nhận ban đầu: {row.department}</p>}
                  {row.borrowedBy && <p className="text-xs">Đơn vị đang mượn: {row.borrowedBy}</p>}
                  {row.observedLocation && <p className="text-xs">Vị trí ghi nhận trong hồ sơ: {row.observedLocation}</p>}
                  <details><summary className="cursor-pointer py-1 text-primary">{row.needsReview || row.note || row.reviewNote ? 'Nguồn và ghi chú' : 'Xem nguồn'}</summary>
                    <div className="space-y-1 py-1">
                      {row.suggestedPercent != null && <p>Tỷ lệ dự kiến ban đầu: {show(row.suggestedPercent)}</p>}
                      {row.sourcePercent != null && <p>Tỷ lệ 2026 trước điều chỉnh: {show(row.sourcePercent)}</p>}
                      {row.sourceRef && <p>Nguồn tính: {row.sourceRef}</p>}
                      {row.source2026Ref && <p>Nguồn 2026: {row.source2026Ref}</p>}
                      {row.note && <p className="whitespace-pre-line">{row.note}</p>}
                      {row.reviewNote && <p className="whitespace-pre-line">HCTH: {row.reviewNote}</p>}</div>
                  </details></td>
                <td className="px-3 py-2 tabular-nums">{show(row.previousPercent)}{row.basis === 'group' && <small className="block">Theo nhóm</small>}</td>
                <td className="px-3 py-2"><strong>{effective(row) == null ? row.omitPercent ? 'Để trống' : 'Chưa có tỷ lệ' : show(effective(row))}</strong>
                  {basisNow(row) === 'purchased' ? <small className="block">Mua năm 2026</small>
                    : !row.omitPercent && row.manualPercent == null && row.sourcePercent == null && !row.holdSuggestion && estimate(row) != null && <small className="block">Dự kiến</small>}</td>
                {editable && <td className="px-3 py-1"><div className="flex flex-wrap items-center gap-2"><button type="button" className={button} aria-expanded={editing === row._id}
                  onClick={() => setEditing(editing === row._id ? null : row._id)}>Điều chỉnh tỷ lệ</button>
                  {row.currentCode !== null && !row.retired && <Link className={button} to={'/equipment/' + encodeURIComponent(row.currentCode ?? row.code) + '?assessment=1'}>Đánh giá thiết bị</Link>}</div></td>}
              </tr>
              {editable && editing === row._id && <tr><td colSpan={4} className="p-2"><Editor row={row} close={() => setEditing(null)} /></td></tr>}
            </Fragment>)}</tbody>
          </table>
        </div>}
        {pages > 1 && <div className="flex items-center gap-3">
          <button type="button" className={button} disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>Trước</button>
          <span>Trang {currentPage}/{pages}</span>
          <button type="button" className={button} disabled={currentPage === pages} onClick={() => setPage(currentPage + 1)}>Sau</button>
        </div>}
        {exceptions.length > 0 && <details><summary className="min-h-11 cursor-pointer py-2 font-medium">Dòng chưa xác định được thiết bị ({exceptions.length})</summary>
          <ul className="max-h-80 divide-y overflow-auto rounded border px-3">{exceptions.map(row => <li key={row._id} className="py-2">
            <strong>{row.name}</strong> · {siteNames[row.site]} · {row.sourceRef}<p className="whitespace-pre-line">{row.note}</p>
          </li>)}</ul></details>}
        </>}
    </div>;
}
