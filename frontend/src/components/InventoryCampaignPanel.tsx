import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import api from '../lib/api';
import { getDepartmentSite, siteNames, type AssetSite } from '../lib/assetSites';
import { getErrorMessage } from '../lib/errors';
import { formatStoredDate } from '../lib/storedDate';
import { clExportFilename, downloadInventoryWorkbook } from '../lib/inventoryExport';
import { inventoryClWorkbook } from '../lib/inventoryClWorkbook';
import { appendReconciliation } from '../lib/campaignReconciliation';
import { appendCampaignCloseSheet } from '../lib/inventoryCampaignExport';
import { missingCampaignAreas } from '../../../backend/helpers/campaignCoverage.js';
import CampaignReconciliationPanel from './CampaignReconciliationPanel';
import type { InventoryAudit } from '../lib/types';
import { countButton, countInput } from './InventoryCountForms';

interface Place { department: string; location: string; locationId?: string }
interface Room extends Place { _id: string; reportId: string; visitedAt?: string; visitedBy?: string }
interface Followup {
  _id: string; reportId?: string; department: string; subject: string; owner: string; dueDate: string;
  resolution?: string; resolvedAt?: string; resolvedBy?: string;
}
interface Campaign {
  _id: string; title: string; period: string; openedAt: string; closedAt?: string; closedBy?: string;
  scope?: 'company' | 'selected';
  coverage?: { departments: string[]; locations: { id: string; label: string }[]; roomListReference?: string;
    exclusions: { kind: 'department' | 'location'; key: string; reason: string }[] };
  rooms: Room[]; followups?: Followup[];
}

function CampaignDetail({ row, editable, audits, openReport }: {
  row: Campaign; editable: boolean; audits: InventoryAudit[]; openReport: (id: string) => void;
}) {
  const client = useQueryClient();
  const [owner, setOwner] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [evidence, setEvidence] = useState<Record<string, string>>({});
  const [overrides, setOverrides] = useState<Record<string, { owner: string; dueDate: string }>>({});
  const update = useMutation({
    mutationFn: (args: { path: string; body?: object }) =>
      api.post<Campaign, object>('/api/inventory/campaigns/' + row._id + args.path, args.body ?? {}),
    onSuccess: saved => client.setQueryData<Campaign[]>(['inventory-campaigns'], rows => rows?.map(r => r._id === saved._id ? saved : r)),
    onError: () => { void client.invalidateQueries({ queryKey: ['inventory-campaigns'] }); },
  });
  const reports = new Map(audits.map(a => [a._id, a]));
  const excel = useMutation({ mutationFn: async () => {
    const ids = [...new Set(row.rooms.map(r => r.reportId))];
    const signed = await Promise.all(ids.map(id => api.get<InventoryAudit>('/api/inventory/audits/' + id)));
    if (!signed.length || signed.some(r => r.campaignId !== row._id || r.status !== 'Hoàn tất')) {
      throw new Error('Chưa tải được đủ các biên bản đã chốt của kỳ.');
    }
    const workbook = await inventoryClWorkbook(signed);
    appendCampaignCloseSheet(workbook, row);
    await appendReconciliation(workbook, row._id);
    await downloadInventoryWorkbook(workbook, clExportFilename(signed));
  } });
  const rooms = row.rooms.map(r => {
    const visit = reports.get(r.reportId)?.roomVisits?.find(v => v.location === r.location);
    return !r.visitedAt && visit ? { ...r, visitedBy: visit.checkedBy, visitedAt: visit.checkedAt } : r;
  });
  const pinned = [...new Set(rooms.map(r => r.reportId))].map(id => reports.get(id));
  const individual = pinned.flatMap(a => a?.items.filter(i => i.countPolicy === 'individual') ?? []);
  const groups = pinned.flatMap(a => a?.productGroups?.filter(g => g.countPolicy !== 'individual') ?? []);
  const ready = rooms.every(r => r.visitedAt && reports.get(r.reportId)?.status === 'Hoàn tất');
  const scopeName = row.scope === 'company'
    ? ('toàn Công ty' + (row.coverage?.exclusions.length ? ' có loại trừ' : ''))
    : 'theo phạm vi đã chọn';
  const preview = useQuery({ queryKey: ['campaign-close-preview', row._id, ...pinned.map(r => r && r._id + '/' + (r.revision ?? 0))],
    enabled: editable && ready && !row.closedAt,
    queryFn: () => api.get<{ basis: string; issues: { key: string; department: string; subject: string }[]; duplicateCode?: string }>(
      '/api/inventory/campaigns/' + row._id + '/close-preview') });
  return <details className="rounded-md border px-3">
    <summary className="cursor-pointer py-3 text-sm font-medium">{row.title} · {row.period} · Kỳ {scopeName} · {row.closedAt ? 'Đã chốt' : 'Đang kiểm'} · {rooms.filter(r => r.visitedAt).length}/{rooms.length} vị trí đã đi</summary>
    <p className="mb-3 text-sm">Danh mục lấy lúc {new Date(row.openedAt).toLocaleString('vi-VN')}{row.closedAt && ' · ' + row.closedBy + ' chốt ngày ' + formatStoredDate(row.closedAt)}</p>
    {row.scope === 'company' && row.coverage && <div className="mb-3 space-y-1 text-sm">
      <p>Đơn vị trong kế hoạch · {new Set(rooms.map(r => r.department)).size}/{row.coverage.departments.length}.
        {' '}Địa điểm có mã trong kế hoạch · {rooms.filter(r => r.locationId).length}/{row.coverage.locations.length}.</p>
      {row.coverage.roomListReference && <p>Danh sách phòng, kho làm căn cứ · {row.coverage.roomListReference}</p>}
      {row.coverage.exclusions.length > 0 && <ul aria-label="Đơn vị và địa điểm loại trừ" className="list-disc pl-5">
        {row.coverage.exclusions.map(x => <li key={x.kind + '/' + x.key}>Loại trừ {x.kind === 'department' ? 'đơn vị ' + x.key
          : 'địa điểm ' + (row.coverage?.locations.find(site => site.id === x.key)?.label ?? x.key)} · {x.reason}</li>)}
      </ul>}
    </div>}
    {pinned.every(Boolean) && <div className="mb-3 grid gap-1 text-sm sm:grid-cols-2" aria-label="Tiến độ theo cách kiểm">
      <p>Thiết bị kiểm riêng · {individual.filter(i => i.presence === 'found').length}/{individual.length} chiếc đã nhận diện
        {individual.some(i => i.presence === 'missing') && ' · ' + individual.filter(i => i.presence === 'missing').length + ' chiếc đã tìm, chưa thấy'}</p>
      <p>Nhóm đếm số lượng · {groups.filter(g => !!g.count || g.equipmentCodes.length === g.individualFound + g.individualMissing).length}/{groups.length} nhóm đã kiểm đủ</p>
    </div>}
    <fieldset disabled={update.isPending} className="space-y-3 pb-4">
      <ul className="divide-y">{rooms.map(r => <li key={r._id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
        <div><strong>{r.location}</strong><p>{r.department} · {r.visitedAt ? 'Đã đi kiểm · ' + r.visitedBy : 'Chưa xác nhận đi kiểm'}</p></div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={countButton} onClick={() => openReport(r.reportId)}>Biên bản · {reports.get(r.reportId)?.status ?? 'Xem'}</button>
          {editable && !row.closedAt && !r.visitedAt && <button type="button" className={countButton}
            onClick={() => update.mutate({ path: '/rooms/' + r._id + '/visit' })}>Xác nhận đã đi kiểm</button>}
        </div>
      </li>)}</ul>
      <CampaignReconciliationPanel id={row._id} editable={editable && !row.closedAt} />
      {row.closedAt && <button className={countButton} disabled={excel.isPending} onClick={() => excel.mutate()}>{excel.isPending ? 'Đang xuất…' : 'Xuất Excel CL cả kỳ đã chốt'}</button>}
      {excel.isError && <p role="alert" className="text-sm text-red-700">{getErrorMessage(excel.error, 'Chưa xuất được tệp CL.')}</p>}
      {editable && !row.closedAt && <form className="space-y-2 border-t pt-3" onSubmit={e => {
        e.preventDefault();
        if (window.confirm('Chốt kỳ ' + scopeName + ' và lưu các biên bản này làm căn cứ đối chiếu?')) update.mutate({ path: '/close', body: {
          basis: preview.data?.basis,
          ...(owner.trim() && { owner: owner.trim() }), ...(dueDate && { dueDate }),
          assignments: (preview.data?.issues ?? []).filter(i => overrides[i.key]).map(i => ({ key: i.key, ...overrides[i.key] })),
        } });
      }}>
        <p className="text-sm">{ready ? 'Giao đầu mối và hạn xử lý cho từng thiết bị cần xác minh, dòng thiếu số sổ hoặc chênh lệch số lượng.' : 'Cần đi đủ các vị trí và chốt từng biên bản trước khi chốt kỳ.'}</p>
        {ready && preview.isError && <button type="button" className={countButton} onClick={() => void preview.refetch()}>Tải lại kết quả đối chiếu</button>}
        {preview.data?.duplicateCode && <p role="alert">Cần đối chiếu mã xuất hiện nhiều lần · {preview.data.duplicateCode}</p>}
        {preview.data && <details className="rounded border px-2"><summary className="cursor-pointer py-2">Xem các dòng cần xử lý ({preview.data.issues.length})</summary>
          <ul className="divide-y">{preview.data.issues.map(i => <li key={i.key} className="space-y-2 py-2 text-sm"><p>{i.department} · {i.subject}</p>
            <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={!!overrides[i.key]} onChange={e => {
              const next = { ...overrides };
              if (e.target.checked) next[i.key] = { owner, dueDate }; else delete next[i.key];
              setOverrides(next);
            }} />Phân công riêng dòng này</label>
            {overrides[i.key] && <div className="grid gap-2 sm:grid-cols-2">
              <label>Đầu mối riêng<input required maxLength={300} value={overrides[i.key].owner} className={countInput}
                onChange={e => setOverrides({ ...overrides, [i.key]: { ...overrides[i.key], owner: e.target.value } })} /></label>
              <label>Hạn riêng<input required type="date" value={overrides[i.key].dueDate} className={countInput}
                onChange={e => setOverrides({ ...overrides, [i.key]: { ...overrides[i.key], dueDate: e.target.value } })} /></label>
            </div>}</li>)}</ul></details>}
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="text-sm">Đầu mối xử lý chênh lệch<input className={countInput} value={owner} maxLength={300} onChange={e => setOwner(e.target.value)} /></label>
          <label className="text-sm">Hạn xử lý<input className={countInput} type="date" value={dueDate} onChange={e => setDueDate(e.target.value)} /></label>
        </div><button className={countButton} disabled={!ready || !preview.isSuccess || !!preview.data.duplicateCode || update.isPending}>Chốt kỳ {scopeName}</button>
      </form>}
      {!!row.followups?.length && <section className="space-y-2 border-t pt-3"><h4 className="font-medium">Việc cần đối chiếu sau chốt kỳ</h4>
        {row.followups.map(task => <div key={task._id} className="rounded-md border p-3 text-sm"><strong>{task.department} · {task.subject}</strong>
          <p>{task.owner} · Hạn {formatStoredDate(task.dueDate)}</p>
          {task.reportId && <button type="button" className="min-h-11 underline" onClick={() => openReport(task.reportId!)}>Mở biên bản gốc</button>}
          {task.resolvedAt ? <p>Đã xử lý · {task.resolvedBy} · {task.resolution}</p> : editable && <form className="flex flex-wrap items-end gap-2" onSubmit={e => {
            e.preventDefault(); update.mutate({ path: '/followups/' + task._id + '/resolve', body: { resolution: evidence[task._id].trim() } });
          }}><label className="flex-1">Kết quả và căn cứ đối chiếu<input required maxLength={1500} className={countInput}
            value={evidence[task._id] ?? ''} onChange={e => setEvidence({ ...evidence, [task._id]: e.target.value })} /></label><button className={countButton}>Ghi kết quả</button></form>}
        </div>)}
      </section>}
      {update.isError && <p role="alert" className="text-sm text-red-700">{getErrorMessage(update.error, 'Chưa cập nhật được kỳ kiểm kê.')}</p>}
    </fieldset>
  </details>;
}

export default function InventoryCampaignPanel({ departments, site, editable, audits, openReport }: {
  departments: string[]; site: AssetSite | null; editable: boolean; audits: InventoryAudit[]; openReport: (id: string) => void;
}) {
  const client = useQueryClient();
  const list = useQuery({ queryKey: ['inventory-campaigns'], queryFn: () => api.get<Campaign[]>('/api/inventory/campaigns') });
  const [period, setPeriod] = useState('');
  const [title, setTitle] = useState('');
  const [scope, setScope] = useState<'selected' | 'company'>('selected');
  const [roomListReference, setRoomListReference] = useState('');
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [places, setPlaces] = useState<Place[]>([]);
  const [chosenDepartment, setDepartment] = useState('');
  const [location, setLocation] = useState('');
  const [locationId, setLocationId] = useState('');
  const directory = useQuery({ queryKey: ['asset-locations', 'campaign-current', 'active'], enabled: editable,
    queryFn: () => api.get<{ id: string; label: string; active: boolean }[]>('/api/equipments/locations/directory') });
  const company = scope === 'company';
  const selectableDepartments = site ? departments.filter(d => getDepartmentSite(d) === site) : departments;
  const department = selectableDepartments.includes(chosenDepartment) ? chosenDepartment : '';
  const activeLocations = (directory.data ?? []).filter(r => r.active);
  const missing = company ? missingCampaignAreas(departments, activeLocations, places) : [];
  const exclusions = missing.map(({ kind, key }) => ({ kind, key, reason: (reasons[kind + '/' + key] ?? '').trim() }));
  const reference = roomListReference.trim();
  const needsReference = company && directory.isSuccess && !activeLocations.length;
  const validReference = reference.length >= 5 || (!needsReference && !reference);
  const canCreate = places.length > 0 && (!company || directory.isSuccess && exclusions.every(x => x.reason) && validReference);
  const create = useMutation({
    mutationFn: () => api.post<Campaign, object>('/api/inventory/campaigns', { title, period, rooms: places, scope, exclusions,
      ...(company && reference && { roomListReference: reference }) }),
    onSuccess: row => {
      client.setQueryData<Campaign[]>(['inventory-campaigns'], (current = []) => [row, ...current.filter(c => c._id !== row._id)]);
      void client.invalidateQueries({ queryKey: ['inventory-audits'] });
      setPlaces([]); setPeriod(''); setTitle(''); setScope('selected'); setReasons({}); setRoomListReference('');
    },
    onError: () => {
      void client.invalidateQueries({ queryKey: ['inventory-departments'] });
      void client.invalidateQueries({ queryKey: ['asset-locations', 'campaign-current', 'active'] });
    },
  });
  const chosen = directory.data?.find(r => r.active && r.id === locationId);
  const add = chosen?.label || location.trim() || department;
  const remainingUnits = selectableDepartments.filter(d => !places.some(p => p.department === d || p.location === d));
  return <section className="space-y-3 rounded-xl border bg-card p-4">
    <h2 className="font-semibold">Kỳ kiểm kê</h2>
    {list.isPending && <p role="status">Đang tải các kỳ kiểm kê…</p>}
    {list.isError && <button className={countButton} onClick={() => void list.refetch()}>Tải lại các kỳ kiểm kê</button>}
    {editable && list.isSuccess && <details className="rounded-md border px-3">
      <summary className="cursor-pointer py-3 text-sm font-medium">Mở kỳ và chọn địa điểm</summary>
      <form className="space-y-3 pb-3" onSubmit={e => { e.preventDefault(); if (canCreate && !create.isPending) create.mutate(); }}>
        <label className="block max-w-sm text-sm">Phạm vi kỳ kiểm kê
          <select className={countInput} value={scope} onChange={e => setScope(e.target.value === 'company' ? 'company' : 'selected')}>
            <option value="selected">Theo đơn vị, địa điểm đã chọn</option><option value="company">Toàn Công ty</option>
          </select>
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm">Tên kỳ<input required maxLength={300} className={countInput} value={title} onChange={e => setTitle(e.target.value)} /></label>
          <label className="text-sm">Mã kỳ<input required maxLength={100} className={countInput} value={period} onChange={e => setPeriod(e.target.value)} placeholder="Ví dụ KK-2026-CuoiNam" /></label>
          <label className="text-sm">Đơn vị phụ trách<select aria-label="Đơn vị phụ trách" className={countInput} value={department} onChange={e => {
            setDepartment(e.target.value); setLocation(''); setLocationId('');
          }}>
            <option value="">Chọn đơn vị</option>{selectableDepartments.map(d => <option key={d}>{d}</option>)}</select></label>
          {!!directory.data?.length && <label className="text-sm">Địa điểm trong danh mục<select aria-label="Địa điểm trong danh mục" className={countInput} value={locationId} onChange={e => setLocationId(e.target.value)}>
            <option value="">Ghi địa điểm thực tế</option>{directory.data.filter(r => r.active).map(r => <option key={r.id} value={r.id}>{r.label} · {r.id}</option>)}</select></label>}
          {!chosen && <label className="text-sm">Cơ sở và vị trí thực kiểm<input className={countInput} value={location} maxLength={300} placeholder={department} onChange={e => setLocation(e.target.value)} /></label>}
        </div><div className="flex flex-wrap gap-2"><button type="button" className={countButton} disabled={!department || places.some(p => p.location === add)}
          onClick={() => { setPlaces([...places, { department, location: add, ...(chosen && { locationId: chosen.id }) }]); setLocation(''); setLocationId(''); }}>Thêm vị trí</button>
          {remainingUnits.length > 0 && <button type="button" className={countButton}
            onClick={() => setPlaces([...places, ...remainingUnits.map(d => ({ department: d, location: d }))])}>
            Thêm địa điểm theo danh sách đơn vị{site && ' · ' + siteNames[site]} ({remainingUnits.length})
          </button>}</div>
        {places.length > 0 && <ul className="max-h-48 overflow-auto text-sm">{places.map(p => <li key={p.location} className="flex items-center justify-between border-b">
          {p.location} · {p.department}<button type="button" className="min-h-11 px-3 underline" aria-label={'Bỏ ' + p.location}
            onClick={() => setPlaces(places.filter(item => item !== p))}>Bỏ</button></li>)}</ul>}
        {company && <section className="space-y-2 rounded-md border p-3 text-sm" aria-label="Đối chiếu phạm vi toàn Công ty">
          <p>Phạm vi được lưu cùng danh mục tại thời điểm mở kỳ. Bổ sung kho, phòng dùng chung hoặc vị trí chưa đăng ký vào danh sách thực kiểm.</p>
          {directory.isPending && <p role="status">Đang đối chiếu danh mục địa điểm…</p>}
          {directory.isError && <button className={countButton} type="button" onClick={() => void directory.refetch()}>Tải lại danh mục địa điểm</button>}
          {directory.isSuccess && <p role="status">{new Set(places.map(p => p.department)).size}/{departments.length} đơn vị đã chọn
            {activeLocations.length ? ' · ' + places.filter(p => p.locationId).length + '/' + activeLocations.length + ' địa điểm có mã đã chọn.'
              : ' · Chưa có địa điểm vật lý trong danh mục. Chỉ các phòng, kho đưa vào kỳ mới được theo dõi việc đi kiểm.'}</p>}
          {directory.isSuccess && <label className="block">Căn cứ danh sách phòng, kho {needsReference ? '(bắt buộc)' : '(nếu có)'}
            <input className={countInput} minLength={5} maxLength={300} required={needsReference}
              placeholder="Tên, ngày lập hoặc số văn bản của danh sách HCTH đã đối chiếu" value={roomListReference}
              onChange={e => setRoomListReference(e.target.value)} />
          </label>}
          {!!missing.length && <details>
            <summary className="cursor-pointer py-2 font-medium">Còn {missing.length} mục ngoài kế hoạch · Ghi lý do loại trừ</summary>
            <p className="mb-2">Thêm mục cần kiểm vào danh sách ở trên. Với từng mục được loại trừ, ghi căn cứ để HCTH ký và xuất cùng kết quả.</p>
            <div className="space-y-2">{missing.map(({ kind, key, label }) => <label key={kind + '/' + key} className="block">
              {kind === 'department' ? 'Đơn vị' : 'Địa điểm'} · {label}
              <input className={countInput} placeholder="Lý do loại trừ" maxLength={1000} value={reasons[kind + '/' + key] ?? ''}
                onChange={e => setReasons({ ...reasons, [kind + '/' + key]: e.target.value })} />
            </label>)}</div>
          </details>}
        </section>}
        <button className={countButton} disabled={create.isPending || !canCreate}>Mở kỳ và lập biên bản ({places.length} vị trí)</button>
        {create.isError && <p role="alert" className="text-sm text-red-700">{getErrorMessage(create.error, 'Chưa mở được kỳ.')}</p>}
      </form>
    </details>}
    {list.data?.filter(row => !site || row.rooms.some(room => getDepartmentSite(room.department) === site))
      .map(row => <CampaignDetail key={row._id} row={row} audits={audits} editable={editable} openReport={openReport} />)}
  </section>;
}
