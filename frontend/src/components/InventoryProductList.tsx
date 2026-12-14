import { useState } from 'react';
import type { InventoryAudit, InventoryItem, InventoryPresence, InventoryProductGroup, InventoryQuantityLine } from '../lib/types';
import { inventoryItemResult, inventoryRecorder } from '../lib/inventoryReport';
import { countUnitConflicts, productActualQuantity } from '../lib/inventoryQuantityReport';
import { exactInventoryCodes, inventoryDeviceNames, inventoryTagCode } from '../lib/inventoryDeviceNames';
import { countButton, countInput, InventoryProductCountForm } from './InventoryCountForms';

export type PhysicalEditor = { kind: 'product' | 'removeProduct'; group: InventoryProductGroup };
type Change = { method: 'patch' | 'put' | 'post'; suffix: string; body: object; message: string };
type Filter = InventoryPresence | 'group' | 'counted' | 'all';
interface ListProps {
  audit: InventoryAudit;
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
const searchText = (text: string) => text.trim().normalize('NFKC').toLocaleLowerCase('vi');
const tagContains = (item: InventoryItem, term: string) =>
  searchText(item.equipmentCode).includes(term) || [item.legacyCode, item.currentCode, item.importedCode].some(code => code && searchText(code).includes(term));
const pageSize = 25;

function IndividualItem({ item, displayName, groupCounted, controls }: {
  item: InventoryItem; displayName: string; groupCounted?: boolean; controls: ListProps;
}) {
  const { audit, legacyClosed } = controls;
  const historical = audit.status === 'Hoàn tất' && audit.inventoryMode !== 'quantity';
  const result = groupCounted && !historical ? 'group' : inventoryItemResult(item, legacyClosed, Boolean(groupCounted));
  return <div className="space-y-1 p-3">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0 break-words">
        <p className="font-medium">{displayName}</p>
        {item.specs && <p className="text-sm">{item.specs}</p>}
        {item.department !== audit.department && <p className="text-sm">{item.department}</p>}
        <p className="text-sm">{result === 'group' ? 'Đã đếm theo nhóm · chưa kiểm riêng thiết bị này'
          : result === 'historical' ? 'Kết quả lưu trước đây' : presenceLabel[result]}</p>
      </div>
    </div>
    {historical && (item.bookStatus || item.bookCondition != null) && <p className="text-sm text-muted-foreground">Theo sổ: {[item.bookStatus, item.bookCondition != null ? item.bookCondition + '%' : ''].filter(Boolean).join(' · ')}</p>}
    {historical && (result === 'found' || result === 'historical') && item.actualStatus && <p className="text-sm">Tình trạng ghi nhận: {[item.actualStatus, item.condition != null ? item.condition + '%' : '', item.recommendation && item.recommendation !== 'Không' ? 'Đề xuất ' + item.recommendation : ''].filter(Boolean).join(' · ')}</p>}
    {result !== 'group' && <>
      {item.observedLocation && <p className="text-sm">Đơn vị quản lý · {item.department}<br />Nơi thực thấy / đã kiểm · {[item.observedDepartment === item.observedLocation ? '' : item.observedDepartment, item.observedLocation].filter(Boolean).join(' · ')}</p>}
      {item.identityEvidence && <p className="text-sm">Căn cứ nhận diện · {item.identityEvidence}</p>}
      {item.note && <p className="whitespace-pre-wrap break-words text-sm">Ghi chú: {item.note}</p>}
      {result !== 'unchecked' && <p className="break-words text-sm">Người kiểm kê: {item.inspectorName || 'Chưa ghi nhận họ tên'}</p>}
      {(item.checkedBy || item.checkedByName || item.checkedAt) && <p className="break-words text-sm text-muted-foreground">Ghi nhận trên hệ thống: {[inventoryRecorder(item), item.checkedAt && dateTime(item.checkedAt)].filter(Boolean).join(' · ')}</p>}
      {item.reconciliationNote && <p className="text-sm text-amber-800">Cần đối chiếu: {item.reconciliationNote}</p>}
    </>}
  </div>;
}

function ProductRow({ group, items, term, exactCodes, deviceNames, line, controls }: {
  group: InventoryProductGroup; items: InventoryItem[]; term: string; exactCodes: Set<string>; deviceNames: Map<string, string>;
  line?: InventoryQuantityLine; controls: ListProps;
}) {
  const { audit, editor, onEdit, onSave, editable, disabled, blocked, legacyClosed } = controls;
  const [disclosure, setDisclosure] = useState<{ term: string; open: boolean } | null>(null);
  const [removeLocation, setRemoveLocation] = useState('');
  const matchedCodes = exactCodes.size ? items.filter(item => exactCodes.has(item.equipmentCode)) : term && !searchText(group.name).includes(term)
    ? items.filter(item => tagContains(item, term)) : [];
  const open = disclosure?.term === term ? disclosure.open : matchedCodes.length > 0;
  const members = matchedCodes.length ? matchedCodes : items;
  const checked = group.individualFound + group.individualMissing;
  const actual = productActualQuantity(group);
  const editing = editor?.group.key === group.key ? editor : null;
  const canCount = editable && !blocked && group.countPolicy !== 'individual';
  const matchesBookRow = line && line.equipmentCodes.length === group.equipmentCodes.length && !line.extraIds.length;
  const bookQuantity = matchesBookRow ? line.bookQuantity : null;
  const bookLabel = bookQuantity ?? (line && !matchesBookRow ? 'Xem dòng sổ liên kết' : 'Chưa có số sổ');
  const unit = group.count?.unit || line?.unit;
  const unitMismatch = countUnitConflicts(group.count?.unit, line);
  const delta = !unitMismatch && line?.confirmed && bookQuantity != null && actual != null ? actual - bookQuantity : null;
  const showMembers = items.length > 1 || checked > 0;
  const readings = group.locationCounts ?? [];
  const removing = readings.find(row => row.location === removeLocation) ?? readings[0];
  const names = [...new Set(items.filter(item => item.presence === 'found' || item.presence === 'missing')
    .map(item => item.inspectorName?.trim()).filter(Boolean))];
  const inspector = group.count ? group.count.inspectorName : names.join(', ');
  return <div className="space-y-2 p-3">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0 space-y-1 break-words">
        <p className="font-semibold">{group.name}</p>
        {group.department !== audit.department && <p className="text-sm">{group.department}</p>}
        {group.specs && <p className="text-sm">{group.specs}</p>}
        {group.countPolicy === 'individual' && <p className="text-sm">Kiểm từng chiếc · {checked}/{items.length} đã ghi nhận</p>}
        {group.ledgerReference && <p className="text-sm text-muted-foreground">Dòng sổ {group.ledgerReference}</p>}
        <p className="text-sm tabular-nums">Danh mục: {items.length} · Theo sổ kế toán: <b>{bookLabel}</b>{bookQuantity != null && line?.unit && ' ' + line.unit} · Thực kiểm: <b>{actual ?? (legacyClosed ? 'Xem kết quả từng thiết bị' : checked ? 'Đang kiểm' : 'Chưa kiểm')}</b>{actual != null && unit && ' ' + unit}</p>
        {unitMismatch && <p className="text-sm text-amber-900">Các kết quả dùng đơn vị tính khác nhau. Hãy kiểm đếm lại và lưu số lượng trước khi xác nhận dòng sổ.</p>}
        {delta != null && <p className="text-sm">{delta === 0 ? 'Khớp số sổ' : delta > 0 ? 'Thừa ' + delta + ' so với sổ' : 'Thiếu ' + -delta + ' so với sổ'}</p>}
        {inspector && <p className="text-sm">Người kiểm kê: {inspector}</p>}
        {group.count?.note && <p className="whitespace-pre-wrap text-sm">{group.count.note}</p>}
        {audit.fieldLocations && audit.fieldLocations.length > 1 && group.countPolicy !== 'individual' &&
          <ul className="text-sm">{audit.fieldLocations.map(room => <li key={room}>{room} · {readings.find(row => row.location === room)?.actualQuantity ?? 'Chưa đếm'}</li>)}</ul>}
      </div>
      {canCount && <button type="button" className={countButton} aria-label={'Ghi số lượng cho ' + group.name}
        onClick={() => onEdit({ kind: 'product', group })}>{group.count ? 'Sửa số lượng' : 'Ghi số lượng'}</button>}
    </div>
    {editing?.kind === 'product' && <InventoryProductCountForm group={editing.group} locations={audit.fieldLocations} hasExtras={Boolean(audit.extras?.length)}
      countedSeparately={[...new Set([
        ...audit.items.filter(item => item.countPolicy === 'individual' && item.presence === 'found'
          && searchText(item.equipmentName) === searchText(group.name)).map(item => item.equipmentCode),
        ...(audit.fieldObservations ?? []).filter(row => row.status === 'matched' && row.targetCode
          && [row.equipmentName, row.targetName].some(name => name && searchText(name) === searchText(group.name))).map(row => row.targetCode!),
      ])]}
      disabled={disabled} onCancel={() => onEdit(null)} onSave={body => onSave({
        method: 'put', suffix: '/product-groups/' + encodeURIComponent(group.key) + '/count',
        body: unitMismatch ? { ...body, unit: '' } : body, message: 'Đã lưu số lượng thực kiểm',
      })} />}
    {matchedCodes.length > 0 && <p className="text-sm">Tìm thấy {matchedCodes.length} thiết bị trong nhóm.</p>}
    {(showMembers || group.count || readings.length > 0) && <button type="button" disabled={blocked} className="min-h-11 text-left text-sm font-medium underline underline-offset-4"
      aria-expanded={open} onClick={() => setDisclosure({ term, open: !open })}>
      {showMembers ? (open ? 'Thu gọn danh sách thiết bị' : 'Xem ' + members.length + ' thiết bị')
        : (open ? 'Thu gọn lần ghi' : 'Chi tiết lần ghi')}
    </button>}
    {open && <div className="space-y-2">
      {(group.count || readings.length > 0) && <>
        {group.count && <p className="text-sm text-muted-foreground">Ghi nhận trên hệ thống: {[inventoryRecorder(group.count), group.count.checkedAt && dateTime(group.count.checkedAt)].filter(Boolean).join(' · ')}</p>}
        {editable && !blocked && <button type="button" className={countButton}
          onClick={() => onEdit({ kind: 'removeProduct', group })}>Bỏ số lượng đã ghi</button>}
      </>}
      {editing?.kind === 'removeProduct' && <div className="space-y-2 rounded-md border p-3">
        {readings.length > 0 && <label className="text-sm">Vị trí cần bỏ kết quả<select className={countInput} value={removing.location}
          onChange={e => setRemoveLocation(e.target.value)}>{readings.map(row => <option key={row.location}>{row.location}</option>)}</select></label>}
        <p>Bỏ số lượng thực kiểm {removing?.actualQuantity ?? group.count?.actualQuantity} đã ghi cho {group.name}?</p>
        <button type="button" className={countButton} disabled={disabled} onClick={() => onSave({ method: 'post',
          suffix: '/product-groups/' + encodeURIComponent(group.key) + '/remove', body: removing ? { location: removing.location } : {}, message: 'Đã bỏ số đếm nhóm' })}>Xác nhận bỏ số lượng</button>{' '}
        <button type="button" className={countButton} disabled={disabled} onClick={() => onEdit(null)}>Hủy</button>
      </div>}
      {showMembers && <ul className="max-h-96 divide-y overflow-y-auto rounded-md border">{members.map(item => <li key={item.equipmentCode}>
        <IndividualItem item={item} displayName={deviceNames.get(item.equipmentCode)!} groupCounted={Boolean(group.count)} controls={controls} />
      </li>)}</ul>}
    </div>}
  </div>;
}

export default function InventoryProductList(controls: ListProps) {
  const { audit, blocked, legacyClosed } = controls;
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [page, setPage] = useState(1);
  const term = searchText(inventoryTagCode(search) || search);
  const items = new Map(audit.items.map(item => [item.equipmentCode, item]));
  const ledgerByCode = new Map((audit.quantityLines ?? []).flatMap(line => line.equipmentCodes.map(code => [code, line] as const)));
  const quantityOnly = audit.inventoryMode === 'quantity' || audit.status === 'Đang kiểm kê';
  const deviceNames = inventoryDeviceNames(audit.items);
  // A scanned tag should select its device even when other tags share that prefix.
  const exactCodes = exactInventoryCodes(audit.items, search);
  const byCode = new Map<string, InventoryProductGroup>();
  for (const group of audit.productGroups ?? []) for (const code of group.equipmentCodes) byCode.set(code, group);
  const rows: ({ item: InventoryItem } | { group: InventoryProductGroup; members: InventoryItem[] })[] = [];
  const seen = new Set<string>();
  for (const item of audit.items) {
    const group = byCode.get(item.equipmentCode);
    if (!group) {
      if (exactCodes.size && !exactCodes.has(item.equipmentCode)) continue;
      if ((filter === 'all' || (filter === 'counted' && ['found','missing'].includes(item.presence ?? '')) || filter === (item.presence ?? 'unchecked'))
        && (tagContains(item, term) || searchText([item.equipmentName, item.specs].filter(Boolean).join(' ')).includes(term))) rows.push({ item });
      continue;
    }
    if (seen.has(group.key)) continue;
    seen.add(group.key);
    if (exactCodes.size && !group.equipmentCodes.some(code => exactCodes.has(code))) continue;
    const members = group.equipmentCodes.flatMap(code => items.get(code) ?? []);
    if (filter === 'group' && !group.count) continue;
    if (filter === 'counted' && !group.count && group.individualFound + group.individualMissing < members.length) continue;
    if (filter === 'unchecked' && (group.count || group.individualFound + group.individualMissing === members.length)) continue;
    if (filter === 'missing' && !group.individualMissing) continue;
    if (filter === 'found' && !group.individualFound) continue;
    if (searchText([group.name, group.specs, group.ledgerReference].filter(Boolean).join(' ')).includes(term)
      || members.some(item => tagContains(item, term))) rows.push({ group, members });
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
          {quantityOnly ? <><option value="unchecked">Chưa kiểm</option><option value="counted">Đã kiểm</option></> : <>
            {Object.entries(presenceLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            <option value="group">Đã đếm theo nhóm</option>
          </>}
        </select>
      </label>}
    </div>
    {rows.length ? <ul className="divide-y rounded-md border">
      {rows.slice((current - 1) * pageSize, current * pageSize).map(row => 'group' in row
        ? <li key={'group/' + row.group.key}><ProductRow group={row.group} items={row.members} term={term} exactCodes={exactCodes} deviceNames={deviceNames} line={ledgerByCode.get(row.group.equipmentCodes[0])} controls={controls} /></li>
        : <li key={'item/' + row.item.equipmentCode}><IndividualItem item={row.item} displayName={deviceNames.get(row.item.equipmentCode)!} controls={controls} /></li>)}
    </ul> : <p className="text-sm">Không có tài sản khớp điều kiện tìm kiếm.</p>}
    {last > 1 && <nav className="flex flex-wrap items-center gap-2 text-sm" aria-label="Trang tài sản trong biên bản">
      <button className={countButton} disabled={current === 1 || blocked} onClick={() => setPage(current - 1)}>Trang trước</button>
      <span>Trang {current}/{last}</span>
      <button className={countButton} disabled={current === last || blocked} onClick={() => setPage(current + 1)}>Trang sau</button>
    </nav>}
  </section>;
}
