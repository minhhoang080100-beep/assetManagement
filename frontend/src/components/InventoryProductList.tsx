import { useState, type FormEvent } from 'react';
import type { AuthUser, InventoryAudit, InventoryItem, InventoryPresence, InventoryProductGroup } from '../lib/types';
import { inventoryItemResult, inventoryRecorder } from '../lib/inventoryReport';
import { exactInventoryCodes, inventoryDeviceNames } from '../lib/inventoryDeviceNames';
import { countButton, countInput, InspectorField, InventoryObservationForm, saveButton } from './InventoryCountForms';

export type PhysicalEditor =
  | { kind: 'item'; item: InventoryItem }
  | { kind: 'product' | 'removeProduct'; group: InventoryProductGroup };
type Change = { method: 'patch' | 'put' | 'post'; suffix: string; body: object; message: string };
type Filter = InventoryPresence | 'group' | 'all';
interface ListProps {
  audit: InventoryAudit;
  user: AuthUser;
  inspectors: string[];
  editable: boolean;
  legacyClosed: boolean;
  editor: PhysicalEditor | null;
  blocked: boolean;
  disabled: boolean;
  onEdit: (editor: PhysicalEditor | null) => void;
  onSave: (change: Change) => void;
}

const presenceLabel = { unchecked: 'Chưa kiểm', found: 'Đã thấy', missing: 'Không tìm thấy' };
const dateTime = (value: string) => new Date(value).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
const searchText = (text: string) => text.trim().normalize('NFC').toLocaleLowerCase('vi');
const pageSize = 25;

function IndividualItem({ item, displayName, groupCounted, controls }: {
  item: InventoryItem; displayName: string; groupCounted?: boolean; controls: ListProps;
}) {
  const { audit, editable, legacyClosed, editor, user, inspectors, disabled, blocked, onEdit, onSave } = controls;
  const result = inventoryItemResult(item, legacyClosed, Boolean(groupCounted));
  return <div className="space-y-1 p-3">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0 break-words">
        <p className="font-medium">{displayName}</p>
        {item.specs && <p className="text-sm">{item.specs}</p>}
        {item.department !== audit.department && <p className="text-sm">{item.department}</p>}
        <p className="text-sm">{result === 'group' ? 'Đã đếm theo nhóm · chưa kiểm riêng thiết bị này'
          : result === 'historical' ? 'Kết quả lưu trước đây' : presenceLabel[result]}</p>
      </div>
      {editable && !blocked && !groupCounted && <button type="button" className={countButton}
        onClick={() => onEdit({ kind: 'item', item })} aria-label={'Ghi kết quả cho ' + displayName}>Ghi kết quả</button>}
    </div>
    {(item.bookStatus || item.bookCondition != null) && <p className="text-sm text-muted-foreground">Theo sổ: {[item.bookStatus, item.bookCondition != null ? item.bookCondition + '%' : ''].filter(Boolean).join(' · ')}</p>}
    {(result === 'found' || result === 'historical') && item.actualStatus && <p className="text-sm">Tình trạng ghi nhận: {[item.actualStatus, item.condition != null ? item.condition + '%' : '', item.recommendation && item.recommendation !== 'Không' ? 'Đề xuất ' + item.recommendation : ''].filter(Boolean).join(' · ')}</p>}
    {result !== 'group' && <>
      {item.note && <p className="whitespace-pre-wrap break-words text-sm">Ghi chú: {item.note}</p>}
      {result !== 'unchecked' && <p className="break-words text-sm">Người kiểm kê: {item.inspectorName || 'Chưa ghi nhận họ tên'}</p>}
      {(item.checkedBy || item.checkedByName || item.checkedAt) && <p className="break-words text-sm text-muted-foreground">Ghi nhận trên hệ thống: {[inventoryRecorder(item), item.checkedAt && dateTime(item.checkedAt)].filter(Boolean).join(' · ')}</p>}
      {item.reconciliationNote && <p className="text-sm text-amber-800">Cần đối chiếu: {item.reconciliationNote}</p>}
    </>}
    {editable && !groupCounted && editor?.kind === 'item' && editor.item.equipmentCode === item.equipmentCode && <InventoryObservationForm
      item={editor.item} displayName={displayName} user={user} inspectorNames={inspectors} disabled={disabled} onCancel={() => onEdit(null)}
      onSave={result => onSave({ method: 'patch', suffix: '/items/' + encodeURIComponent(item.equipmentCode),
        body: result, message: 'Đã lưu kết quả kiểm kê' })} />}
  </div>;
}

function GroupCountForm({ group, controls }: { group: InventoryProductGroup; controls: ListProps }) {
  const { audit, user, inspectors, disabled, onEdit, onSave } = controls;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const raw = String(values.get('actualQuantity') ?? '').trim();
    const actualQuantity = Number(raw);
    const inspectorName = String(values.get('inspectorName') ?? '').trim();
    if (!raw || !Number.isSafeInteger(actualQuantity) || actualQuantity < group.individualFound || !inspectorName) return;
    onSave({ method: 'put', suffix: '/product-groups/' + encodeURIComponent(group.key) + '/count',
      body: { actualQuantity, inspectorName, note: String(values.get('note') ?? '').trim() }, message: 'Đã lưu số lượng thực kiểm' });
  }
  return <form onSubmit={submit} className="space-y-3 rounded-md border bg-slate-50 p-3">
    <fieldset disabled={disabled} className="grid gap-3 sm:grid-cols-2">
      <legend className="mb-2 font-semibold">Ghi số lượng thực kiểm · {group.name}</legend>
      <label className="block text-sm sm:col-span-2">Số lượng thực kiểm cả nhóm
        <input autoFocus required name="actualQuantity" type="number" min={group.individualFound} step={1}
          max={Number.MAX_SAFE_INTEGER} defaultValue={group.count?.actualQuantity ?? ''} className={countInput} />
      </label>
      {group.individualFound > 0 && <p className="text-sm sm:col-span-2">Tính cả {group.individualFound} thiết bị đã tìm thấy khi kiểm riêng.</p>}
      {Boolean(audit.extras?.length) && <p className="text-sm sm:col-span-2">Loại khỏi số đếm nhóm các tài sản đã ghi ở mục Tài sản ngoài sổ.</p>}
      <InspectorField user={user} inspectorNames={inspectors} savedName={group.count?.inspectorName} />
      <label className="block text-sm sm:col-span-2">Ghi chú kiểm đếm
        <textarea name="note" defaultValue={group.count?.note} maxLength={3000} className={countInput + ' min-h-16 py-2'} />
      </label>
    </fieldset>
    <div className="flex flex-wrap gap-2">
      <button disabled={disabled} type="submit" className={saveButton}>Lưu số lượng</button>
      <button disabled={disabled} type="button" className={countButton} onClick={() => onEdit(null)}>Hủy</button>
    </div>
  </form>;
}

function ProductRow({ group, items, term, exactCodes, deviceNames, controls }: {
  group: InventoryProductGroup; items: InventoryItem[]; term: string; exactCodes: Set<string>; deviceNames: Map<string, string>; controls: ListProps;
}) {
  const { audit, editor, onEdit, onSave, editable, disabled, blocked, legacyClosed } = controls;
  const [disclosure, setDisclosure] = useState<{ term: string; open: boolean } | null>(null);
  const matchedCodes = exactCodes.size ? items.filter(item => exactCodes.has(item.equipmentCode)) : term && !searchText(group.name).includes(term)
    ? items.filter(item => searchText(item.equipmentCode).includes(term)) : [];
  const open = disclosure?.term === term ? disclosure.open : matchedCodes.length > 0;
  const members = matchedCodes.length ? matchedCodes : items;
  const checked = group.individualFound + group.individualMissing;
  const actual = group.count?.actualQuantity ?? (checked === items.length ? group.individualFound : null);
  const editing = editor && 'group' in editor && editor.group.key === group.key ? editor : null;
  const canCount = editable && !blocked && (Boolean(group.count) || checked < items.length);
  return <div className="space-y-2 p-3">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0 space-y-1 break-words">
        <p className="font-semibold">{group.name}</p>
        {group.department !== audit.department && <p className="text-sm">{group.department}</p>}
        {group.specs && <p className="text-sm">{group.specs}</p>}
        {group.ledgerReference && <p className="text-sm text-muted-foreground">Dòng sổ {group.ledgerReference}</p>}
        <p className="text-sm tabular-nums">Danh mục: <b>{items.length}</b> · Thực kiểm: <b>{actual ?? (legacyClosed ? 'Xem kết quả từng thiết bị' : checked ? 'Đang kiểm từng thiết bị' : 'Chưa kiểm')}</b></p>
        {group.count && actual !== null && actual !== items.length && <p className="text-sm text-amber-900">
          {actual < items.length ? 'Ít hơn danh mục ' : 'Nhiều hơn danh mục '}{Math.abs(actual - items.length)}
        </p>}
        {checked > 0 && <p className="text-sm text-muted-foreground">Đã kiểm riêng {checked}/{items.length} thiết bị · Đã thấy {group.individualFound} · Không tìm thấy {group.individualMissing}</p>}
        {group.count && <p className="text-sm">Người kiểm kê: {group.count.inspectorName}</p>}
        {group.count?.note && <p className="whitespace-pre-wrap text-sm">{group.count.note}</p>}
      </div>
      {canCount && <button type="button" className={countButton} aria-label={'Ghi số lượng cho ' + group.name}
        onClick={() => onEdit({ kind: 'product', group })}>{group.count ? 'Sửa số lượng' : 'Ghi số lượng'}</button>}
    </div>
    {editing?.kind === 'product' && <GroupCountForm group={editing.group} controls={controls} />}
    {matchedCodes.length > 0 && <p className="text-sm">Tìm thấy {matchedCodes.length} thiết bị trong nhóm.</p>}
    <button type="button" disabled={blocked} className="min-h-11 text-left text-sm font-medium underline underline-offset-4"
      aria-expanded={open} onClick={() => setDisclosure({ term, open: !open })}>
      {open ? 'Thu gọn danh sách thiết bị' : 'Xem ' + members.length + ' thiết bị'}
    </button>
    {open && <div className="space-y-2">
      {group.count && <>
        <p className="text-sm text-muted-foreground">Ghi nhận trên hệ thống: {[inventoryRecorder(group.count), group.count.checkedAt && dateTime(group.count.checkedAt)].filter(Boolean).join(' · ')}</p>
        {editable && !blocked && <button type="button" className={countButton}
          onClick={() => onEdit({ kind: 'removeProduct', group })}>Bỏ số đếm nhóm để kiểm từng thiết bị</button>}
      </>}
      {editing?.kind === 'removeProduct' && <div className="space-y-2 rounded-md border p-3">
        <p>Bỏ số thực kiểm {group.count?.actualQuantity} của nhóm {group.name}? Sau đó có thể ghi riêng từng thiết bị.</p>
        <button type="button" className={countButton} disabled={disabled} onClick={() => onSave({ method: 'post',
          suffix: '/product-groups/' + encodeURIComponent(group.key) + '/remove', body: {}, message: 'Đã bỏ số đếm nhóm' })}>Xác nhận bỏ số đếm nhóm</button>{' '}
        <button type="button" className={countButton} disabled={disabled} onClick={() => onEdit(null)}>Hủy</button>
      </div>}
      <ul className="max-h-96 divide-y overflow-y-auto rounded-md border">{members.map(item => <li key={item.equipmentCode}>
        <IndividualItem item={item} displayName={deviceNames.get(item.equipmentCode)!} groupCounted={Boolean(group.count)} controls={controls} />
      </li>)}</ul>
    </div>}
  </div>;
}

export default function InventoryProductList(controls: ListProps) {
  const { audit, blocked, legacyClosed } = controls;
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [page, setPage] = useState(1);
  const term = searchText(search);
  const items = new Map(audit.items.map(item => [item.equipmentCode, item]));
  const deviceNames = inventoryDeviceNames(audit.items);
  // A scanned tag should select its device even when other tags share that prefix.
  const exactCodes = exactInventoryCodes([...items.keys()], search);
  const byCode = new Map<string, InventoryProductGroup>();
  for (const group of audit.productGroups ?? []) for (const code of group.equipmentCodes) byCode.set(code, group);
  const rows: ({ item: InventoryItem } | { group: InventoryProductGroup; members: InventoryItem[] })[] = [];
  const seen = new Set<string>();
  for (const item of audit.items) {
    const group = byCode.get(item.equipmentCode);
    if (!group) {
      if (exactCodes.size && !exactCodes.has(item.equipmentCode)) continue;
      if ((filter === 'all' || filter === (item.presence ?? 'unchecked'))
        && searchText([item.equipmentCode, item.equipmentName, item.specs].filter(Boolean).join(' ')).includes(term)) rows.push({ item });
      continue;
    }
    if (seen.has(group.key)) continue;
    seen.add(group.key);
    if (exactCodes.size && !group.equipmentCodes.some(code => exactCodes.has(code))) continue;
    const members = group.equipmentCodes.flatMap(code => items.get(code) ?? []);
    if (filter === 'group' && !group.count) continue;
    if (filter === 'unchecked' && (group.count || group.individualFound + group.individualMissing === members.length)) continue;
    if (filter === 'missing' && !group.individualMissing) continue;
    if (filter === 'found' && !group.individualFound) continue;
    if (searchText([group.name, group.specs, group.ledgerReference].filter(Boolean).join(' ')).includes(term)
      || group.equipmentCodes.some(code => searchText(code).includes(term))) rows.push({ group, members });
  }
  const last = Math.max(1, Math.ceil(rows.length / pageSize));
  const current = Math.min(page, last);
  return <section aria-label="Kiểm đếm tài sản" className="space-y-3">
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="block text-sm">Tìm tài sản trong biên bản
        <input type="search" placeholder="Tên thiết bị hoặc mã tem" value={search} disabled={blocked}
          onChange={event => { setSearch(event.target.value); setPage(1); }} className={countInput} />
      </label>
      {!legacyClosed && <label className="block text-sm">Lọc kết quả
        <select value={filter} disabled={blocked} onChange={event => { setFilter(event.target.value as Filter); setPage(1); }} className={countInput}>
          <option value="all">Tất cả kết quả</option>
          {Object.entries(presenceLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          <option value="group">Đã đếm theo nhóm</option>
        </select>
      </label>}
    </div>
    {rows.length ? <ul className="divide-y rounded-md border">
      {rows.slice((current - 1) * pageSize, current * pageSize).map(row => 'group' in row
        ? <li key={'group/' + row.group.key}><ProductRow group={row.group} items={row.members} term={term} exactCodes={exactCodes} deviceNames={deviceNames} controls={controls} /></li>
        : <li key={'item/' + row.item.equipmentCode}><IndividualItem item={row.item} displayName={deviceNames.get(row.item.equipmentCode)!} controls={controls} /></li>)}
    </ul> : <p className="text-sm">Không có tài sản khớp điều kiện tìm kiếm.</p>}
    {last > 1 && <nav className="flex flex-wrap items-center gap-2 text-sm" aria-label="Trang tài sản trong biên bản">
      <button className={countButton} disabled={current === 1 || blocked} onClick={() => setPage(current - 1)}>Trang trước</button>
      <span>Trang {current}/{last}</span>
      <button className={countButton} disabled={current === last || blocked} onClick={() => setPage(current + 1)}>Trang sau</button>
    </nav>}
  </section>;
}
