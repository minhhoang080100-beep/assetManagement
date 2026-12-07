import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import api, { ApiError } from '../lib/api';
import { getErrorMessage } from '../lib/errors';
import { inventoryInspectorNames, inventoryRecorder } from '../lib/inventoryReport';
import { isHcthRole } from '../lib/access';
import type { AuthUser, InventoryAudit, InventoryItem, InventoryPresence, InventoryExtra } from '../lib/types';
import InventoryReportActions from './InventoryReportActions';
import InventoryCustodyPanel from './InventoryCustodyPanel';
import InventoryCounterForm from './InventoryCounterForm';
import InventoryQuantitySection, { type QuantityEditor } from './InventoryQuantitySection';
import { countButton, countInput, saveButton, InventoryObservationForm, InventoryExtraForm } from './InventoryCountForms';

type Editor = { revision: number } & (
  | { kind: 'item'; item: InventoryItem }
  | { kind: 'extra'; entry?: InventoryExtra }
  | { kind: 'remove'; entry: InventoryExtra }
  | { kind: 'counters' }
  | { kind: 'close' }
  | QuantityEditor
);
type Request = { method: 'patch' | 'post' | 'put'; suffix?: string; body: object; message: string; closes?: boolean };
const presenceLabel = { unchecked: 'Chưa kiểm', found: 'Đã thấy', missing: 'Không tìm thấy' };
const pageSize = 25;
const dateTime = (value: string) => new Date(value).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });

export default function InventoryAuditCard({ audit, user, open, onToggle }: {
  audit: InventoryAudit; user: AuthUser; open: boolean; onToggle: () => void;
}) {
  const isHcth = isHcthRole(user.role);
  const queryClient = useQueryClient();
  const [draftEditor, setEditor] = useState<Editor | null>(null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<InventoryPresence | 'all'>('all');
  const [page, setPage] = useState(1);
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);
  const canManage = isHcth && audit.status === 'Đang kiểm kê';
  const editable = audit.status === 'Đang kiểm kê' && (isHcth || (audit.canRecord === true && user.isNamedAccount === true));
  const quantityScope = Boolean(audit.department && (audit.creationScope === 'department' || audit.creationScope === 'selection')
    && audit.items.every(item => item.department === audit.department));
  const managementEditor = draftEditor?.kind === 'counters' || draftEditor?.kind === 'close'
    || (draftEditor?.kind === 'quantity' && draftEditor.action !== 'count');
  const editor = (managementEditor ? canManage : editable) && (draftEditor?.kind !== 'quantity' || quantityScope) ? draftEditor : null;
  const assigned = audit.counters ?? [];
  const extras = audit.extras ?? [];
  const checked = audit.items.filter(item => item.presence === 'found' || item.presence === 'missing').length;
  const missing = audit.items.filter(item => item.presence === 'missing').length;
  const remaining = audit.items.length - checked;
  const quantities = audit.quantityLines ?? [];
  const awaitingCounts = quantities.filter(line => !line.confirmed).length;
  const empty = audit.items.length + extras.length + quantities.length === 0;
  const closeDisabled = remaining > 0 || awaitingCounts > 0 || empty;
  const legacyClosed = audit.inventoryVersion !== 2 && audit.status === 'Hoàn tất'
    && audit.items.some(item => !item.presence);
  const revision = audit.revision ?? 0;
  const mutation = useMutation({
    mutationFn: (request: Request) => api[request.method]<InventoryAudit>(
      '/api/inventory/audits/' + audit._id + (request.suffix ?? ''), request.body,
    ),
    onSuccess: async (updated, request) => {
      // A focus refetch may have started before the write committed. Ignore its
      // stale response, then replace only the report returned by this write.
      await queryClient.cancelQueries({ queryKey: ['inventory-audits'], exact: true });
      queryClient.setQueryData<InventoryAudit[]>(['inventory-audits'], (current = []) => current.map(old =>
        old._id === updated._id && (old.revision ?? 0) <= (updated.revision ?? 0) ? updated : old));
      if (request.closes) void queryClient.invalidateQueries({ queryKey: ['equipments'] });
      setEditor(null);
      setError('');
      setStale(false);
      toast.success(request.message);
    },
    onError: (reason: unknown, request) => {
      setError(getErrorMessage(reason, 'Không thể lưu biên bản. Vui lòng thử lại.'));
      if (request.suffix === '/counters') void queryClient.invalidateQueries({ queryKey: ['inventory-counter-candidates'] });
      if (reason instanceof ApiError && [403, 404, 409].includes(reason.status)) {
        setStale(true);
        void queryClient.invalidateQueries({ queryKey: ['inventory-audits'] });
        if (reason.status !== 409) toast.error('Quyền truy cập đã thay đổi. Đang tải lại danh sách biên bản.');
      }
    },
  });
  function edit(next: Editor | null) {
    setEditor(next);
    setError('');
    setStale(false);
  }
  const busy = mutation.isPending;
  const outdated = stale || (editor !== null && editor.revision !== revision);
  const term = search.trim().toLocaleLowerCase('vi');
  const filtered = open ? audit.items.filter(item =>
    (filter === 'all' || filter === (item.presence ?? 'unchecked'))
    && (item.equipmentCode + ' ' + item.equipmentName).toLocaleLowerCase('vi').includes(term)) : [];
  const lastPage = Math.max(1, Math.ceil(filtered.length / pageSize));
  const shownPage = Math.min(page, lastPage);
  const inspectors = open ? inventoryInspectorNames(audit) : [];

  return <article id={'inventory-audit-' + audit._id} className="space-y-3 border-t p-4">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <h3 className="break-words font-semibold">{audit.title}</h3>
        <p className="break-words text-sm text-muted-foreground">{audit.department || 'Chưa ghi đơn vị'} · Kỳ {audit.period} · {audit.status}</p>
        {audit.recountOf && <p className="break-words text-sm text-muted-foreground">Kiểm kê lại biên bản {audit.recountOf}</p>}
      </div>
      <button type="button" className={countButton} aria-expanded={open} disabled={busy}
        onClick={() => { edit(null); onToggle(); }}>{open ? 'Thu gọn biên bản' : 'Mở biên bản'}</button>
    </div>
    <p className="text-sm" aria-live="polite">{legacyClosed
      ? 'Biên bản cũ · ' + audit.items.length + ' dòng tài sản'
      : `Đã kiểm ${checked}/${audit.items.length} · Chưa kiểm ${remaining} · Không tìm thấy ${missing} · Ngoài sổ ${extras.length}`}</p>
    {open && <>
      <p className="break-words text-sm"><strong>Người kiểm kê</strong> · {inspectors.join(', ') || 'Chưa ghi nhận họ tên'}</p>
      <InventoryReportActions audit={audit} />
      {isHcth && (canManage || assigned.length > 0) && <section aria-label="Phân công kiểm đếm" className="space-y-2">
        <h4 className="text-sm font-medium">Người được phân công kiểm đếm</h4>
        <p className="break-words text-sm">{assigned.length > 0
          ? assigned.map(person => person.fullName + ' (' + person.username + ')').join(', ') : 'Chưa phân công'}</p>
        {canManage && !editor && <button type="button" className={countButton}
          onClick={() => edit({ kind: 'counters', revision })}>Phân công người kiểm đếm</button>}
        {canManage && editor?.kind === 'counters' && <InventoryCounterForm assigned={assigned} busy={busy}
          outdated={outdated} onCancel={() => edit(null)} onSave={(counters, reason) => mutation.mutate({
            method: 'put', suffix: '/counters', body: { counters, reason, expectedRevision: editor.revision },
            message: 'Đã lưu phân công kiểm đếm',
          })} />}
      </section>}
      {!isHcth && editable && <p className="text-sm font-medium text-emerald-800">Bạn được phân công ghi kết quả trên biên bản này.</p>}
      {audit.status === 'Hoàn tất' && <InventoryCustodyPanel record={audit} kind="audits" />}
      {(error || outdated) && <div role="alert" className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
        {error && <p>{error}</p>}
        {outdated && <><p>Kiểm tra lại phiên bản mới nhất trước khi tiếp tục nhập liệu.</p>
          <button type="button" className={countButton} onClick={() => { edit(null); void queryClient.invalidateQueries({ queryKey: ['inventory-audits'] }); }}>Đóng biểu mẫu và tải lại</button></>}
      </div>}
      <InventoryQuantitySection audit={audit} user={user} canManage={canManage && quantityScope} canRecord={editable && quantityScope}
        knownScope={quantityScope} inspectorNames={inspectors} editor={editor?.kind === 'quantity' ? editor : null}
        blocked={Boolean(editor && editor.kind !== 'quantity')} disabled={busy || outdated}
        onEdit={next => edit(next ? { ...next, revision } : null)}
        onSave={request => {
          if (editor?.kind === 'quantity' && !busy && !outdated) mutation.mutate({ ...request, body: { ...request.body, expectedRevision: editor.revision } });
        }} />
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm">Tìm tài sản trong biên bản
          <input type="search" placeholder="Mã hoặc tên tài sản" value={search} disabled={Boolean(editor)}
            onChange={e => { setSearch(e.target.value); setPage(1); }} className={countInput} />
        </label>
        {!legacyClosed && <label className="block text-sm">Lọc kết quả
          <select value={filter} disabled={Boolean(editor)} onChange={e => { setFilter(e.target.value as typeof filter); setPage(1); }} className={countInput}>
            <option value="all">Tất cả kết quả</option>
            {Object.entries(presenceLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>}
      </div>
      <ul className="divide-y rounded-md border">
        {filtered.slice((shownPage - 1) * pageSize, shownPage * pageSize).map(item => <li className="space-y-1 p-3" key={item.equipmentCode}>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 break-words">
              <p className="font-medium">{item.equipmentCode} · {item.equipmentName}</p>
              {item.department !== audit.department && <p className="text-sm">{item.department}</p>}
              <p className="text-sm">{legacyClosed && !item.presence ? 'Kết quả lưu trước đây' : presenceLabel[item.presence ?? 'unchecked']}</p>
            </div>
            {editable && !editor && <button type="button" className={countButton}
              onClick={() => edit({ kind: 'item', item, revision })} aria-label={'Ghi kết quả cho ' + item.equipmentCode}>Ghi kết quả</button>}
          </div>
          {(item.bookStatus || item.bookCondition != null) && <p className="text-sm text-muted-foreground">Theo sổ: {[item.bookStatus, item.bookCondition != null ? item.bookCondition + '%' : ''].filter(Boolean).join(' · ')}</p>}
          {(item.presence === 'found' || (legacyClosed && !item.presence)) && item.actualStatus && <p className="text-sm">Tình trạng ghi nhận: {[item.actualStatus, item.condition != null ? item.condition + '%' : '', item.recommendation && item.recommendation !== 'Không' ? 'Đề xuất ' + item.recommendation : ''].filter(Boolean).join(' · ')}</p>}
          {item.note && <p className="whitespace-pre-wrap break-words text-sm">Ghi chú: {item.note}</p>}
          {(item.presence === 'found' || item.presence === 'missing' || legacyClosed) && <p className="break-words text-sm">Người kiểm kê: {item.inspectorName || 'Chưa ghi nhận họ tên'}</p>}
          {(item.checkedBy || item.checkedByName || item.checkedAt) && <p className="break-words text-sm text-muted-foreground">Ghi nhận trên hệ thống: {[inventoryRecorder(item), item.checkedAt && dateTime(item.checkedAt)].filter(Boolean).join(' · ')}</p>}
          {item.reconciliationNote && <p className="text-sm text-amber-800">Cần đối chiếu: {item.reconciliationNote}</p>}
          {editable && editor?.kind === 'item' && editor.item.equipmentCode === item.equipmentCode && <InventoryObservationForm
            item={editor.item} user={user} inspectorNames={inspectors} disabled={busy || outdated} onCancel={() => edit(null)}
            onSave={result => mutation.mutate({ method: 'patch', suffix: '/items/' + encodeURIComponent(item.equipmentCode),
              body: { expectedRevision: editor.revision, ...result }, message: 'Đã lưu kết quả kiểm kê' })} />}
        </li>)}
      </ul>
      {filtered.length === 0 && <p className="text-sm">Không có tài sản khớp điều kiện tìm kiếm.</p>}
      {lastPage > 1 && <nav className="flex flex-wrap items-center gap-2 text-sm" aria-label="Trang tài sản trong biên bản">
        <button className={countButton} disabled={shownPage === 1 || Boolean(editor)} onClick={() => setPage(shownPage - 1)}>Trang trước</button>
        <span>Trang {shownPage}/{lastPage}</span>
        <button className={countButton} disabled={shownPage === lastPage || Boolean(editor)} onClick={() => setPage(shownPage + 1)}>Trang sau</button>
      </nav>}
      <section aria-label="Tài sản ngoài sổ" className="space-y-2">
        <h4 className="font-medium">Tài sản ngoài sổ ({extras.length})</h4>
        {extras.map(entry => <div key={entry._id} className="space-y-1 rounded-md border p-3 text-sm">
          <p className="break-words font-semibold">{entry.equipmentName}{entry.equipmentCode && ' · ' + entry.equipmentCode}</p>
          <p className="whitespace-pre-wrap break-words">{entry.note}</p>
          <p className="break-words">Người kiểm kê: {entry.inspectorName || 'Chưa ghi nhận họ tên'}</p>
          <p className="break-words text-muted-foreground">Ghi nhận trên hệ thống: {inventoryRecorder(entry)} · {dateTime(entry.checkedAt)}</p>
          {editable && !editor && <div className="flex flex-wrap gap-2">
            <button type="button" className={countButton} onClick={() => edit({ kind: 'extra', entry, revision })}>Sửa dòng</button>
            <button type="button" className={countButton} onClick={() => edit({ kind: 'remove', entry, revision })}>Bỏ dòng</button>
          </div>}
        </div>)}
        {editable && !editor && <button className={countButton} onClick={() => edit({ kind: 'extra', revision })}>Ghi tài sản ngoài sổ</button>}
        {editable && editor?.kind === 'extra' && <InventoryExtraForm entry={editor.entry} user={user} inspectorNames={inspectors} disabled={busy || outdated} onCancel={() => edit(null)}
          onSave={data => mutation.mutate({
            method: editor.entry ? 'patch' : 'post', suffix: '/extras' + (editor.entry ? '/' + encodeURIComponent(editor.entry._id) : ''),
            body: { ...data, expectedRevision: editor.revision }, message: 'Đã lưu dòng ngoài sổ',
          })} />}
        {editable && editor?.kind === 'remove' && <div className="space-y-2 rounded border p-3">
          <p>Bỏ dòng ngoài sổ “{editor.entry.equipmentName}” khỏi biên bản?</p>
          <button type="button" className={countButton} disabled={busy || outdated} onClick={() => mutation.mutate({
            method: 'post', suffix: '/extras/' + encodeURIComponent(editor.entry._id) + '/remove', body: { expectedRevision: editor.revision },
            message: 'Đã bỏ dòng ngoài sổ',
          })}>Xác nhận bỏ dòng</button>{' '}
          <button type="button" className={countButton} disabled={busy} onClick={() => edit(null)}>Hủy</button>
        </div>}
      </section>
      {canManage && empty && <p className="text-sm text-muted-foreground">Thêm dòng sổ hoặc tài sản thực kiểm để có thể chốt biên bản.</p>}
      {canManage && awaitingCounts > 0 && <p className="text-sm text-amber-900">Cần xác nhận thực kiểm {awaitingCounts} dòng sổ trước khi chốt.</p>}
      {canManage && !editor && <button className={saveButton} disabled={closeDisabled} onClick={() => edit({ kind: 'close', revision })}>
        Chốt biên bản
      </button>}
      {canManage && editor?.kind === 'close' && <div className="space-y-2 rounded-md border border-emerald-300 p-3">
        <p>Chốt biên bản gồm {audit.items.length} mã tài sản, {extras.length} dòng ngoài sổ và {quantities.length} dòng đối chiếu số lượng? Sau khi chốt, kết quả chỉ còn được xem và in.</p>
        <button type="button" className={saveButton} disabled={busy || outdated || closeDisabled} onClick={() => mutation.mutate({
          method: 'put', body: { status: 'Hoàn tất', expectedRevision: editor.revision },
          message: 'Đã chốt biên bản kiểm kê', closes: true,
        })}>Xác nhận chốt</button>{' '}
        <button type="button" className={countButton} disabled={busy} onClick={() => edit(null)}>Hủy</button>
      </div>}
      {busy && <p role="status" className="text-sm">Đang lưu biên bản…</p>}
    </>}
  </article>;
}
