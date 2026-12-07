import { useId, useState, type FormEvent } from 'react';
import { isHcthRole } from '../lib/access';
import type { AuthUser, InventoryActualStatus, InventoryExtra, InventoryItem } from '../lib/types';

export const countInput = 'mt-1 min-h-11 w-full rounded-md border bg-white px-3 text-sm';
export const countButton = 'min-h-11 rounded-md border bg-white px-3 text-sm font-medium hover:bg-slate-50 disabled:opacity-50';
export const saveButton = 'min-h-11 rounded-md bg-emerald-700 px-4 text-sm font-medium text-white hover:bg-emerald-800 disabled:opacity-50';

type Observation = { inspectorName: string } & (
  | { presence: 'missing'; note: string }
  | { presence: 'found'; actualStatus: InventoryActualStatus; condition: number; recommendation: NonNullable<InventoryItem['recommendation']>; note: string });
export type ExtraEntry = Pick<InventoryExtra, 'equipmentName' | 'equipmentCode' | 'note'> & { inspectorName: string };

interface EditControls {
  user: AuthUser;
  inspectorNames: string[];
  disabled: boolean;
  onCancel: () => void;
}

export function InspectorField({ user, savedName, inspectorNames }: Pick<EditControls, 'user' | 'inspectorNames'> & { savedName?: string }) {
  const listId = useId();
  const canEnterName = isHcthRole(user.role);
  return <label className="block text-sm sm:col-span-2">Họ tên người kiểm kê{canEnterName && ' (bắt buộc)'}
    {canEnterName
      ? <><input name="inspectorName" required maxLength={200} pattern=".*\S.*" autoComplete="off"
          defaultValue={savedName ?? ''} list={inspectorNames.length ? listId : undefined}
          placeholder="Họ tên người trực tiếp kiểm kê" className={countInput} />
          {inspectorNames.length > 0 && <datalist id={listId}>
            {inspectorNames.map(name => <option key={name} value={name} />)}
          </datalist>}</>
      : <input name="inspectorName" readOnly value={user.isNamedAccount ? user.fullName : ''} className={countInput + ' bg-slate-100'} />}
  </label>;
}

export function InventoryObservationForm({ item, displayName = item.equipmentName, user, inspectorNames, disabled, onCancel, onSave }: EditControls & {
  item: InventoryItem;
  displayName?: string;
  onSave: (result: Observation) => void;
}) {
  const [presence, setPresence] = useState(item.presence === 'found' || item.presence === 'missing' ? item.presence : '');
  const [note, setNote] = useState(item.note ?? '');
  const oldObservation = item.presence === 'found';
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const inspectorName = String(data.get('inspectorName') ?? '').trim();
    if (!inspectorName) return;
    const trimmedNote = note.trim();
    if (presence === 'missing') {
      if (!trimmedNote) {
        const field = event.currentTarget.elements.namedItem('note') as HTMLTextAreaElement;
        field.setCustomValidity('Nhập ghi chú về việc kiểm tra.');
        field.reportValidity();
        return;
      }
      onSave({ inspectorName, presence, note: trimmedNote });
    } else if (presence === 'found') {
      onSave({
        inspectorName, presence, note: trimmedNote,
        actualStatus: data.get('actualStatus') as InventoryActualStatus,
        condition: Number(data.get('condition')),
        recommendation: data.get('recommendation') as NonNullable<InventoryItem['recommendation']>,
      });
    }
  }
  return (
    <form onSubmit={submit} className="my-2 rounded-lg border bg-slate-50 p-3">
      <fieldset disabled={disabled} className="grid gap-3 sm:grid-cols-2">
        <legend className="mb-2 font-semibold">Ghi kết quả thực địa · {displayName}</legend>
        <InspectorField user={user} savedName={item.inspectorName} inspectorNames={inspectorNames} />
        <label className="block text-sm sm:col-span-2">Kết quả kiểm đếm
          <select required autoFocus className={countInput} value={presence} onChange={e => setPresence(e.target.value)}>
            <option value="">Chọn kết quả</option>
            <option value="found">Đã thấy</option>
            <option value="missing">Không tìm thấy</option>
          </select>
        </label>
        {presence === 'found' && <>
          <label className="block text-sm">Tình trạng thực tế
            <select required name="actualStatus" defaultValue={oldObservation ? item.actualStatus : ''} className={countInput}>
              <option value="">Chọn tình trạng</option>
              <option>Tốt</option><option>Kém phẩm chất</option><option>Đang sửa chữa</option>
            </select>
          </label>
          <label className="block text-sm">Chất lượng thực tế (%)
            <input required name="condition" type="number" step="any" min={0} max={100} defaultValue={oldObservation ? item.condition : ''} className={countInput} />
          </label>
          <label className="block text-sm sm:col-span-2">Đề xuất xử lý
            <select name="recommendation" defaultValue={oldObservation ? item.recommendation : 'Không'} className={countInput}>
              <option>Không</option><option>Sửa chữa</option><option>Thanh lý</option>
            </select>
          </label>
        </>}
        <label className="block text-sm sm:col-span-2">{presence === 'missing' ? 'Ghi chú về tài sản không tìm thấy (bắt buộc)' : 'Ghi chú thực địa'}
          <textarea name="note" required={presence === 'missing'} maxLength={3000}
            onChange={e => { e.currentTarget.setCustomValidity(''); setNote(e.target.value); }}
            key={presence === 'missing' ? 'missing-note' : 'other-note'}
            value={note} className={countInput + ' min-h-20 py-2'} />
        </label>
      </fieldset>
      <div className="mt-3 flex flex-wrap gap-2">
        <button disabled={disabled || !presence} className={saveButton} type="submit">Lưu kết quả</button>
        <button disabled={disabled} className={countButton} type="button" onClick={onCancel}>Hủy</button>
      </div>
    </form>
  );
}

export function InventoryExtraForm({ entry, user, inspectorNames, disabled, onCancel, onSave }: EditControls & {
  entry?: InventoryExtra;
  onSave: (data: ExtraEntry) => void;
}) {
  const [editTag, setEditTag] = useState(false);
  return (
    <form className="rounded-lg border bg-slate-50 p-3" onSubmit={event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const inspectorName = String(form.get('inspectorName') ?? '').trim();
      const equipmentName = String(form.get('equipmentName')).trim();
      const equipmentCode = String(form.get('equipmentCode') ?? entry?.equipmentCode ?? '').trim();
      const note = String(form.get('note')).trim();
      if (inspectorName && equipmentName && note) onSave({ inspectorName, equipmentName, equipmentCode, note });
    }}>
      <fieldset disabled={disabled} className="grid gap-3 sm:grid-cols-2">
        <legend className="mb-2 font-semibold">{entry ? 'Sửa dòng ngoài sổ' : 'Ghi nhận tài sản ngoài sổ'}</legend>
        <InspectorField user={user} savedName={entry?.inspectorName} inspectorNames={inspectorNames} />
        <label className="text-sm">Tên tài sản
          <input autoFocus required pattern=".*\S.*" name="equipmentName" maxLength={500} defaultValue={entry?.equipmentName} className={countInput} />
        </label>
        {entry?.equipmentCode && <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={editTag} onChange={event => setEditTag(event.target.checked)} /> Thay đổi mã tem đã lưu
        </label>}
        {(!entry?.equipmentCode || editTag) && <label className="text-sm">{entry?.equipmentCode ? 'Mã tem mới (để trống để xóa mã đã lưu)' : 'Mã ghi trên tem (nếu có)'}
          <input name="equipmentCode" maxLength={200} className={countInput} />
        </label>}
        <label className="text-sm sm:col-span-2">Vị trí hoặc mô tả để đối chiếu
          <textarea name="note" required maxLength={3000} defaultValue={entry?.note}
            onInput={e => e.currentTarget.setCustomValidity('')}
            onBlur={e => e.currentTarget.setCustomValidity(!e.currentTarget.value.trim() ? 'Nhập vị trí hoặc mô tả tài sản.' : '')}
            className={countInput + ' min-h-20 py-2'} />
        </label>
      </fieldset>
      <div className="mt-3 flex flex-wrap gap-2">
        <button disabled={disabled} type="submit" className={saveButton}>Lưu tài sản ngoài sổ</button>
        <button disabled={disabled} type="button" className={countButton} onClick={onCancel}>Hủy</button>
      </div>
    </form>
  );
}
