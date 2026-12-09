import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import api, { ApiError } from '../lib/api';
import { getErrorMessage } from '../lib/errors';
import { inventoryDeviceNames, inventoryExtraNames } from '../lib/inventoryDeviceNames';
import { hasLegacyInventoryResults, inventoryInspectorNames, inventoryRecorder } from '../lib/inventoryReport';
import { inventoryClInspectorNames } from '../lib/inventoryClWorkbook';
import { countUnitConflicts } from '../lib/inventoryQuantityReport';
import { isHcthRole } from '../lib/access';
import type { AuthUser, InventoryAudit, InventoryExtra } from '../lib/types';
import InventoryReportActions from './InventoryReportActions';
import InventoryCustodyPanel from './InventoryCustodyPanel';
import InventoryCounterForm from './InventoryCounterForm';
import InventoryQuantitySection, { type QuantityEditor } from './InventoryQuantitySection';
import { countButton, countInput, saveButton, InspectorField, InventoryExtraForm } from './InventoryCountForms';
import InventoryProductList, { type PhysicalEditor } from './InventoryProductList';
import InventoryFieldPanel, { type FieldEditor } from './InventoryFieldPanel';

type Editor = { revision: number } & (
  | PhysicalEditor
  | FieldEditor
  | { kind: 'extra'; entry?: InventoryExtra }
  | { kind: 'remove'; entry: InventoryExtra }
  | { kind: 'counters' }
  | { kind: 'inspector' }
  | { kind: 'close' }
  | { kind: 'visit'; location: string }
  | QuantityEditor
);
type Request = { method: 'patch' | 'post' | 'put'; suffix?: string; body: object; message: string };
const dateTime = (value: string) => new Date(value).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });

function inspectorTargets(audit: InventoryAudit, extraNames: Map<string, string>) {
  const gaps = audit.missingInspectors ?? [];
  if (!gaps.length) return [];
  const names = inventoryDeviceNames(audit.items);
  const groups = new Map(audit.productGroups?.map(group => [group.key, group]));
  return gaps.map(gap => {
    let label = gap.label;
    if (gap.kind === 'item') label = names.get(gap.key) ?? 'Tài sản trong biên bản';
    if (gap.kind === 'extra') label = 'Ngoài sổ · ' + (extraNames.get(gap.key) ?? 'Tài sản ngoài sổ');
    if (gap.kind === 'group') {
      const group = groups.get(gap.key);
      label = group ? ['Nhóm ' + group.name, group.specs, group.department !== audit.department && group.department,
        group.ledgerReference && 'Dòng sổ ' + group.ledgerReference].filter(Boolean).join(' · ') : 'Nhóm tài sản';
    }
    return { ...gap, label };
  });
}

export default function InventoryAuditCard({ audit, user, open, onToggle }: {
  audit: InventoryAudit; user: AuthUser; open: boolean; onToggle: () => void;
}) {
  const isHcth = isHcthRole(user.role);
  const queryClient = useQueryClient();
  const [draftEditor, setEditor] = useState<Editor | null>(null);
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);
  const canManage = isHcth && audit.status === 'Đang kiểm kê';
  const editable = audit.status === 'Đang kiểm kê' && (isHcth || (audit.canRecord === true && user.isNamedAccount === true));
  const quantityScope = Boolean(audit.department && (audit.creationScope === 'department' || audit.creationScope === 'selection')
    && audit.items.every(item => item.department === audit.department));
  const managementEditor = draftEditor?.kind === 'counters' || draftEditor?.kind === 'close' || draftEditor?.kind === 'inspector' || draftEditor?.kind === 'resolve'
    || (draftEditor?.kind === 'quantity' && draftEditor.action !== 'count');
  const editor = (managementEditor ? canManage : editable) && (draftEditor?.kind !== 'quantity' || quantityScope) ? draftEditor : null;
  const assigned = audit.counters ?? [];
  const extras = audit.extras ?? [];
  const extraNames = inventoryExtraNames(extras);
  const checked = audit.items.filter(item => item.presence === 'found' || item.presence === 'missing').length;
  const missing = audit.items.filter(item => item.presence === 'missing').length;
  const groups = audit.productGroups ?? [];
  const groupedCodes = new Set(groups.flatMap(group => group.equipmentCodes));
  const productRows = audit.items.length - groupedCodes.size + groups.length;
  const remainingRows = groups.filter(group => !group.count && group.individualFound + group.individualMissing < group.equipmentCodes.length).length
    + audit.items.filter(item => !groupedCodes.has(item.equipmentCode) && (item.presence ?? 'unchecked') === 'unchecked').length;
  const remaining = audit.items.length - checked;
  const quantities = audit.quantityLines ?? [];
  const awaitingCounts = quantities.filter(line => !line.confirmed).length;
  const empty = audit.items.length + extras.length + quantities.length === 0;
  const missingInspectors = inspectorTargets(audit, extraNames);
  const pendingField = audit.fieldObservations?.some(row => row.status === 'pending');
  const scopeRooms = audit.fieldLocations?.length ? audit.fieldLocations : [audit.department || ''];
  const roomsToVisit = scopeRooms.filter(location => !audit.roomVisits?.some(v => v.location === location)
    && !groups.some(group => group.locationCounts?.some(row => row.location === location)));
  const closeDisabled = remainingRows > 0 || awaitingCounts > 0 || missingInspectors.length > 0 || pendingField
    || (empty || scopeRooms.length > 1) && roomsToVisit.length > 0;
  const legacyClosed = audit.inventoryMode !== 'quantity' && hasLegacyInventoryResults(audit);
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
      if (request.suffix?.endsWith('/resolve')) await queryClient.invalidateQueries({ queryKey: ['inventory-audits'] });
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
  const inspectorNames = audit.status === 'Đang kiểm kê' || audit.inventoryMode === 'quantity'
    ? inventoryClInspectorNames : inventoryInspectorNames;
  const inspectors = open ? inspectorNames(audit) : [];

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
      : groups.length || audit.inventoryMode === 'quantity' ? `${productRows} dòng sản phẩm · ${audit.items.length} tài sản · Còn ${remainingRows} dòng cần kiểm · Ngoài sổ ${extras.length} dòng`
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
      {audit.fieldWorkflow && <InventoryFieldPanel audit={audit} reports={queryClient.getQueryData<InventoryAudit[]>(['inventory-audits']) ?? [audit]}
        editor={editor?.kind === 'field' || editor?.kind === 'observe' || editor?.kind === 'resolve' ? editor : null}
        editable={editable} manage={canManage} blocked={Boolean(editor)} disabled={busy || outdated}
        onEdit={next => edit(next ? { ...next, revision } : null)}
        onSave={request => {
          if (editor && !busy && !outdated) mutation.mutate({ ...request, body: { ...request.body, expectedRevision: editor.revision } });
        }} />}
      <InventoryProductList audit={audit} editable={editable} legacyClosed={legacyClosed}
        editor={editor?.kind === 'product' || editor?.kind === 'removeProduct' ? editor : null}
        blocked={Boolean(editor)} disabled={busy || outdated}
        onEdit={next => edit(next ? { ...next, revision } : null)}
        onSave={request => {
          if (editor && !busy && !outdated) mutation.mutate({ ...request, body: { ...request.body, expectedRevision: editor.revision } });
        }} />
      <InventoryQuantitySection audit={audit} user={user} canManage={canManage && quantityScope} canRecord={editable && quantityScope}
        knownScope={quantityScope} inspectorNames={inspectors} editor={editor?.kind === 'quantity' ? editor : null}
        blocked={Boolean(editor && editor.kind !== 'quantity')} disabled={busy || outdated}
        onEdit={next => edit(next ? { ...next, revision } : null)}
        onSave={request => {
          if (editor?.kind === 'quantity' && !busy && !outdated) mutation.mutate({ ...request, body: { ...request.body, expectedRevision: editor.revision } });
        }} />
      <section aria-label="Tài sản ngoài sổ" className="space-y-2">
        <h4 className="font-medium">Tài sản ngoài sổ ({extras.length} dòng)</h4>
        {extras.map(entry => <div key={entry._id} className="space-y-1 rounded-md border p-3 text-sm">
          <p className="break-words font-semibold">{extraNames.get(entry._id)}</p>
          <p>Thực kiểm: <b>{entry.actualQuantity ?? 1}</b>{entry.unit && ' ' + entry.unit}</p>
          {entry.note && <p className="whitespace-pre-wrap break-words">{entry.note}</p>}
          <p className="break-words">Người kiểm kê: {entry.inspectorName || 'Chưa ghi nhận họ tên'}</p>
          <p className="break-words text-muted-foreground">Ghi nhận trên hệ thống: {inventoryRecorder(entry)} · {dateTime(entry.checkedAt)}</p>
          {editable && !editor && !audit.fieldObservations?.some(row => row.extraId === entry._id) && <div className="flex flex-wrap gap-2">
            <button type="button" className={countButton} onClick={() => edit({ kind: 'extra', entry, revision })}>Sửa dòng</button>
            <button type="button" className={countButton} onClick={() => edit({ kind: 'remove', entry, revision })}>Bỏ dòng</button>
          </div>}
        </div>)}
        {editable && !editor && <button className={countButton} onClick={() => edit({ kind: 'extra', revision })}>Ghi tài sản ngoài sổ</button>}
        {editable && editor?.kind === 'extra' && <InventoryExtraForm entry={editor.entry} user={user} inspectorNames={inspectors} disabled={busy || outdated} onCancel={() => edit(null)}
          onSave={data => {
            const entry = editor.entry;
            const line = entry && quantities.find(row => row.extraIds.includes(entry._id));
            mutation.mutate({
              method: entry ? 'patch' : 'post', suffix: '/extras' + (entry ? '/' + encodeURIComponent(entry._id) : ''),
              body: { ...data, ...(countUnitConflicts(entry?.unit, line) && { unit: '' }), expectedRevision: editor.revision },
              message: 'Đã lưu dòng ngoài sổ',
            });
          }} />}
        {editable && editor?.kind === 'remove' && <div className="space-y-2 rounded border p-3">
          <p>Bỏ dòng ngoài sổ “{extraNames.get(editor.entry._id)}” khỏi biên bản?</p>
          <button type="button" className={countButton} disabled={busy || outdated} onClick={() => mutation.mutate({
            method: 'post', suffix: '/extras/' + encodeURIComponent(editor.entry._id) + '/remove', body: { expectedRevision: editor.revision },
            message: 'Đã bỏ dòng ngoài sổ',
          })}>Xác nhận bỏ dòng</button>{' '}
          <button type="button" className={countButton} disabled={busy} onClick={() => edit(null)}>Hủy</button>
        </div>}
      </section>
      {editable && (empty || scopeRooms.length > 1) && audit.fieldWorkflow && !editor && roomsToVisit.map(location =>
        <button key={location} className={countButton} disabled={busy || outdated}
          onClick={() => edit({ kind: 'visit', revision, location })}>Xác nhận đã kiểm hết {location}</button>)}
      {editable && editor?.kind === 'visit' && <div className="space-y-2 rounded-md border p-3">
        <p>Đã kiểm hết {editor.location} và ghi lại mọi thiết bị tìm thấy tại đây?</p>
        <button className={saveButton} disabled={busy || outdated} onClick={() => mutation.mutate({ method: 'put', suffix: '/room-visit',
          body: { expectedRevision: editor.revision, location: editor.location }, message: 'Đã ghi nhận việc kiểm tra phòng' })}>Xác nhận đã đi kiểm</button>{' '}
        <button className={countButton} disabled={busy} onClick={() => edit(null)}>Hủy</button>
      </div>}
      {audit.roomVisits?.map(visit => <p key={visit.location} className="text-sm">Đã kiểm hết {visit.location} · {visit.checkedBy} · {dateTime(visit.checkedAt)}</p>)}
      {canManage && empty && !audit.fieldWorkflow && <p className="text-sm text-muted-foreground">Thêm dòng sổ hoặc tài sản thực kiểm để có thể chốt biên bản.</p>}
      {canManage && awaitingCounts > 0 && <p className="text-sm text-amber-900">Cần xác nhận thực kiểm {awaitingCounts} dòng sổ trước khi chốt.</p>}
      {canManage && missingInspectors.length > 0 && <section aria-label="Bổ sung người kiểm kê" className="space-y-2 rounded-md border border-amber-300 p-3">
        <p className="text-sm font-medium">Cần bổ sung họ tên người trực tiếp kiểm kê cho {missingInspectors.length} kết quả trước khi chốt.</p>
        {editor?.kind === 'inspector' ? <form className="space-y-3" onSubmit={event => {
          event.preventDefault();
          if (busy || outdated) return;
          const data = new FormData(event.currentTarget);
          const target = missingInspectors.find(entry => entry.kind + ':' + entry.key === data.get('target'));
          const inspectorName = String(data.get('inspectorName') ?? '').trim();
          if (!target || !inspectorName) return;
          mutation.mutate({ method: 'patch', suffix: '/inspector',
            body: { kind: target.kind, key: target.key, inspectorName, expectedRevision: editor.revision },
            message: 'Đã bổ sung họ tên người kiểm kê' });
        }}>
          <fieldset disabled={busy || outdated} className="grid gap-2">
            <label className="block text-sm">Kết quả cần bổ sung
              <select name="target" className={countInput}>{missingInspectors.map(entry =>
                <option key={entry.kind + ':' + entry.key} value={entry.kind + ':' + entry.key}>{entry.label}</option>)}</select>
            </label>
            <InspectorField user={user} inspectorNames={inspectors} />
          </fieldset>
          <button type="submit" disabled={busy || outdated} className={saveButton}>Lưu họ tên</button>{' '}
          <button type="button" disabled={busy} className={countButton} onClick={() => edit(null)}>Hủy</button>
        </form> : <>
          <p className="break-words text-sm">{missingInspectors.slice(0, 3).map(entry => entry.label).join(' · ')}{missingInspectors.length > 3 && '…'}</p>
          {!editor && <button type="button" className={countButton} onClick={() => edit({ kind: 'inspector', revision })}>Bổ sung họ tên</button>}
        </>}
      </section>}
      {canManage && !editor && <button className={saveButton} disabled={closeDisabled} onClick={() => edit({ kind: 'close', revision })}>
        Chốt biên bản
      </button>}
      {canManage && editor?.kind === 'close' && <div className="space-y-2 rounded-md border border-emerald-300 p-3">
        <p>Chốt kết quả kiểm đếm của {productRows} dòng sản phẩm, {extras.length} dòng ngoài sổ và {quantities.length} dòng đối chiếu? Sau khi chốt, bạn có thể xuất biên bản Excel.</p>
        <button type="button" className={saveButton} disabled={busy || outdated || closeDisabled} onClick={() => mutation.mutate({
          method: 'put', body: { status: 'Hoàn tất', expectedRevision: editor.revision },
          message: 'Đã chốt biên bản kiểm kê',
        })}>Xác nhận chốt</button>{' '}
        <button type="button" className={countButton} disabled={busy} onClick={() => edit(null)}>Hủy</button>
      </div>}
      {busy && <p role="status" className="text-sm">Đang lưu biên bản…</p>}
    </>}
  </article>;
}
