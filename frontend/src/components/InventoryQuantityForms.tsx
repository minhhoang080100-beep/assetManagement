import { useState, type FormEvent } from 'react';
import { isHcthRole } from '../lib/access';
import { exactInventoryCodes, inventoryDeviceNames, inventoryExtraNames } from '../lib/inventoryDeviceNames';
import type { AuthUser, InventoryAudit, InventoryQuantityDefinition, InventoryQuantityLine } from '../lib/types';
import { countButton, countInput, InspectorField, saveButton } from './InventoryCountForms';

interface Controls {
  disabled: boolean;
  onCancel: () => void;
}

function quantityKey(text: string) {
  return text.trim().normalize('NFC').toLocaleLowerCase('vi');
}

export function InventoryQuantityDefinitionForm({ audit, line, disabled, onCancel, onSave }: Controls & {
  audit: InventoryAudit;
  line?: InventoryQuantityLine;
  onSave: (definition: InventoryQuantityDefinition) => void;
}) {
  const [mode, setMode] = useState<InventoryQuantityDefinition['mode']>(line?.mode ?? 'coded');
  const [codes, setCodes] = useState(new Set(line?.equipmentCodes ?? []));
  const [extras, setExtras] = useState(new Set(line?.extraIds ?? []));
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const others = (audit.quantityLines ?? []).filter(other => other._id !== line?._id);
  const reservedCodes = new Set(others.flatMap(other => other.equipmentCodes));
  const reservedExtras = new Set(others.flatMap(other => other.extraIds));
  const term = quantityKey(search);
  const itemNames = inventoryDeviceNames(audit.items);
  const extraNames = inventoryExtraNames(audit.extras ?? []);
  const available = [
    ...audit.items.filter(item => !reservedCodes.has(item.equipmentCode)).map(item => ({
      id: item.equipmentCode, label: itemNames.get(item.equipmentCode) ?? item.equipmentName, code: item.equipmentCode, isExtra: false,
      legacyCode: item.legacyCode, currentCode: item.currentCode, importedCode: item.importedCode,
    })),
    ...(audit.extras ?? []).filter(extra => !reservedExtras.has(extra._id)).map(extra => ({
      id: extra._id, label: (extraNames.get(extra._id) ?? extra.equipmentName) + ' · Ngoài sổ', code: extra.equipmentCode ?? '', isExtra: true,
      legacyCode: undefined, currentCode: undefined, importedCode: undefined,
    })),
  ];
  const exactCodes = exactInventoryCodes([
    ...audit.items, ...(audit.extras ?? []).flatMap(extra => extra.equipmentCode ? [{ equipmentCode: extra.equipmentCode }] : []),
  ], search);
  const matches = (choice: typeof available[number]) => exactCodes.size ? exactCodes.has(choice.code)
    : quantityKey(choice.label).includes(term) || quantityKey(choice.code).includes(term) || [choice.legacyCode, choice.currentCode, choice.importedCode].some(code => code && quantityKey(code).includes(term));
  const availableItems = new Map(available.filter(choice => !choice.isExtra).map(choice => [choice.id, choice]));
  const availableGroups = (audit.productGroups ?? []).filter(group =>
    group.equipmentCodes.length > 1 && group.equipmentCodes.every(code => !reservedCodes.has(code)));
  const groupedCodes = new Set(availableGroups.flatMap(group => group.equipmentCodes));
  const groups = availableGroups.map(group => {
    const matchesGroup = !exactCodes.size && quantityKey([group.name, group.specs].filter(Boolean).join(' ')).includes(term);
    const members = group.equipmentCodes.map(code => availableItems.get(code))
      .filter(choice => choice !== undefined).filter(choice => matchesGroup || matches(choice));
    return { group, members, matchesGroup };
  }).filter(({ members }) => members.length > 0);
  const singleChoices = available.filter(choice => (choice.isExtra || !groupedCodes.has(choice.id)) && matches(choice));

  function choose(choice: typeof available[number]) {
    return <label key={(choice.isExtra ? 'extra/' : 'item/') + choice.id}
      className="flex min-h-11 items-center gap-2 border-b px-1 text-sm last:border-0">
      <input type="checkbox" checked={(choice.isExtra ? extras : codes).has(choice.id)} onChange={event => {
        const next = new Set(choice.isExtra ? extras : codes);
        if (event.target.checked) next.add(choice.id); else next.delete(choice.id);
        (choice.isExtra ? setExtras : setCodes)(next);
      }} />{choice.label}
    </label>;
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const reference = String(data.get('reference') ?? '').trim();
    const name = String(data.get('name') ?? '').trim();
    const rawBook = String(data.get('bookQuantity') ?? '');
    const bookQuantity = rawBook === '' ? null : Number(rawBook);
    if (!reference || !name) return setError('Nhập mã dòng sổ và tên tài sản.');
    if (others.some(other => quantityKey(other.reference) === quantityKey(reference))) {
      return setError('Mã dòng sổ đã có trong biên bản. Hãy kiểm tra lại mã hoặc sửa dòng hiện có.');
    }
    if (bookQuantity !== null && (!Number.isSafeInteger(bookQuantity) || bookQuantity < 0)) {
      return setError('Số lượng theo sổ phải là số nguyên không âm.');
    }
    const equipmentCodes = mode === 'coded' ? [...codes] : [];
    const extraIds = mode === 'coded' ? [...extras] : [];
    if (audit.creationScope === 'selection' && !equipmentCodes.length && !extraIds.length) {
      return setError('Chọn ít nhất một tài sản thuộc phạm vi biên bản để liên kết với dòng sổ.');
    }
    onSave({ reference, name, unit: line?.unit, bookQuantity, mode, equipmentCodes, extraIds });
  }

  return <form className="rounded-lg border bg-slate-50 p-3" onSubmit={submit}>
    <fieldset disabled={disabled} className="grid gap-3 sm:grid-cols-2">
      <legend className="mb-2 font-semibold">{line ? 'Sửa dòng sổ kế toán' : 'Thêm dòng sổ kế toán'}</legend>
      <label className="text-sm">Mã dòng sổ
        <input autoFocus required name="reference" maxLength={200} pattern=".*\S.*" defaultValue={line?.reference} className={countInput} />
      </label>
      <label className="text-sm">Tên tài sản trên sổ
        <input required name="name" maxLength={500} pattern=".*\S.*" defaultValue={line?.name} className={countInput} />
      </label>
      <label className="text-sm">Số lượng theo sổ kế toán
        <input name="bookQuantity" type="number" min={0} step={1} max={Number.MAX_SAFE_INTEGER} defaultValue={line?.bookQuantity ?? ''}
          placeholder="Để trống nếu chưa có số liệu" className={countInput} />
      </label>
      {audit.creationScope === 'department' && <label className="text-sm sm:col-span-2">Cách kiểm đếm
        <select name="mode" value={mode} onChange={event => setMode(event.target.value as typeof mode)} className={countInput}>
          <option value="coded">Lấy số đếm từ sản phẩm liên kết</option>
          <option value="bulk">Đếm theo lô (nhập số lượng trực tiếp)</option>
        </select>
      </label>}
      {mode === 'coded' ? <fieldset className="min-w-0 space-y-2 rounded-md border bg-white p-3 sm:col-span-2">
        <legend className="px-1 text-sm font-medium">Tài sản liên kết ({codes.size + extras.size})</legend>
        <p className="text-sm text-muted-foreground">Số thực kiểm của dòng sổ được cộng từ số lượng của các sản phẩm đã liên kết.</p>
        {audit.creationScope === 'department' && !codes.size && !extras.size && <p className="text-sm text-muted-foreground">
          Có thể lưu dòng sổ rồi liên kết sản phẩm sau. Nếu kiểm trực tiếp một lô ngoài danh mục, chọn “Đếm theo lô”.
        </p>}
        <label className="block text-sm">Tìm tài sản để liên kết
          <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Mã hoặc tên tài sản" className={countInput} />
        </label>
        <div className="max-h-56 overflow-y-auto">
          {groups.map(({ group, members, matchesGroup }) => {
            const selected = group.equipmentCodes.filter(code => codes.has(code)).length;
            return <div className="border-b p-1 text-sm" key={group.key}>
              <label className="flex min-h-11 items-center gap-2">
                <input type="checkbox" checked={selected === group.equipmentCodes.length}
                  ref={node => { if (node) node.indeterminate = selected > 0 && selected < group.equipmentCodes.length; }}
                  onChange={event => {
                    const next = new Set(codes);
                    for (const code of group.equipmentCodes) {
                      if (event.target.checked) next.add(code); else next.delete(code);
                    }
                    setCodes(next);
                  }} />Chọn cả nhóm {group.name}{group.specs && ' · ' + group.specs} ({group.equipmentCodes.length} tài sản)
              </label>
              {group.count ? <p className="pl-5 text-muted-foreground">Đã kiểm theo nhóm. Liên kết cả nhóm để dùng số thực kiểm {group.count.actualQuantity}.</p>
                : <details open={matchesGroup ? undefined : true} className="pl-5"><summary className="w-fit cursor-pointer py-2">Chọn từng tài sản ({selected} đã chọn)</summary>
                  {members.map(choose)}
                </details>}
            </div>;
          })}
          {singleChoices.map(choose)}
          {!groups.length && !singleChoices.length && <p className="py-2 text-sm text-muted-foreground">Không có tài sản phù hợp để liên kết.</p>}
        </div>
      </fieldset> : <p className="text-sm text-muted-foreground sm:col-span-2">Chỉ nhập số lượng của lô này. Tài sản đã đối chiếu theo mã được kiểm ở dòng riêng.</p>}
      {line && (line.confirmed || line.countedQuantity != null) && <p className="text-sm text-amber-900 sm:col-span-2">Khi sửa dữ liệu sổ hoặc liên kết, kiểm tra lại kết quả thực kiểm trước khi chốt.</p>}
    </fieldset>
    {error && <p role="alert" className="mt-2 text-sm text-red-800">{error}</p>}
    <div className="mt-3 flex flex-wrap gap-2">
      <button type="submit" disabled={disabled} className={saveButton}>Lưu dòng sổ</button>
      <button type="button" disabled={disabled} className={countButton} onClick={onCancel}>Hủy</button>
    </div>
  </form>;
}

export type QuantityCount = { countedQuantity?: number; confirmed: boolean; inspectorName?: string; note: string };

export function InventoryQuantityCountForm({ line, user, inspectorNames, disabled, onCancel, onSave }: Controls & {
  line: InventoryQuantityLine; user: AuthUser; inspectorNames: string[];
  onSave: (count: QuantityCount) => void;
}) {
  const [count, setCount] = useState(line.countedQuantity == null ? '' : String(line.countedQuantity));
  const [confirmed, setConfirmed] = useState(line.confirmed);
  const bulk = line.mode === 'bulk';
  const linked = line.equipmentCodes.length + line.extraIds.length;
  const ready = bulk ? (count !== '' && Number.isSafeInteger(Number(count)) && Number(count) >= 0) : line.countReady;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    if ((confirmed && !ready) || (bulk && !ready)) return;
    const result: QuantityCount = { confirmed, note: String(data.get('note') ?? '').trim() };
    if (bulk) result.countedQuantity = Number(count);
    if (isHcthRole(user.role)) result.inspectorName = String(data.get('inspectorName') ?? '').trim();
    onSave(result);
  }
  return <form className="rounded-lg border bg-slate-50 p-3" onSubmit={submit}>
    <fieldset disabled={disabled} className="grid gap-3 sm:grid-cols-2">
      <legend className="mb-2 font-semibold">Ghi kết quả đếm · {line.reference}</legend>
      <InspectorField user={user} inspectorNames={inspectorNames} savedName={line.inspectorName} />
      {bulk ? <label className="text-sm">Số lượng thực kiểm
        <input required name="countedQuantity" type="number" min={0} step={1} max={Number.MAX_SAFE_INTEGER}
          value={count} onChange={e => setCount(e.target.value)} className={countInput} />
      </label> : <p className="text-sm sm:col-span-2">Số lượng từ các sản phẩm liên kết: <strong>{line.actualQuantity ?? 'Chưa có kết quả'}</strong>.
        {line.unitConflict ? ' Các kết quả cũ dùng đơn vị tính khác nhau. Hãy kiểm đếm lại và lưu số lượng của các sản phẩm hoặc tài sản ngoài sổ liên quan trước khi xác nhận.'
          : linked === 0 ? ' HCTH cần liên kết tài sản trước khi xác nhận.'
          : ready ? ' Đã có đủ số thực kiểm để xác nhận.' : ' Hãy ghi số lượng của các sản phẩm liên kết trước khi xác nhận.'}</p>}
      <label className="text-sm sm:col-span-2">Ghi chú kiểm đếm
        <textarea name="note" maxLength={3000} defaultValue={line.note} className={countInput + ' min-h-16 py-2'} />
      </label>
      <label className="flex min-h-11 items-center gap-2 text-sm sm:col-span-2">
        <input type="checkbox" name="confirmed" checked={confirmed} disabled={!ready && !confirmed}
          onChange={e => setConfirmed(e.target.checked)} />Xác nhận đã đếm xong dòng này
      </label>
    </fieldset>
    <div className="mt-3 flex flex-wrap gap-2">
      <button type="submit" className={saveButton} disabled={disabled || (bulk && !ready) || (confirmed && !ready)}>Lưu kết quả đếm</button>
      <button type="button" className={countButton} disabled={disabled} onClick={onCancel}>Hủy</button>
    </div>
  </form>;
}
