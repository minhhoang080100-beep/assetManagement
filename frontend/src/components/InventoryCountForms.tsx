import { useId, useState } from 'react';
import { isHcthRole } from '../lib/access';
import type { AuthUser, InventoryExtra, InventoryProductGroup } from '../lib/types';

export const countInput = 'mt-1 min-h-11 w-full rounded-md border bg-white px-3 text-sm';
export const countButton = 'min-h-11 rounded-md border bg-white px-3 text-sm font-medium hover:bg-slate-50 disabled:opacity-50';
export const saveButton = 'min-h-11 rounded-md bg-emerald-700 px-4 text-sm font-medium text-white hover:bg-emerald-800 disabled:opacity-50';

export type ExtraEntry = Pick<InventoryExtra, 'equipmentName' | 'equipmentCode' | 'note'> & {
  inspectorName: string; actualQuantity: number;
};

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

export function InventoryProductCountForm({ group, hasExtras, countedSeparately = [], locations = [], disabled, onCancel, onSave }: Pick<EditControls, 'disabled' | 'onCancel'> & {
  group: InventoryProductGroup;
  hasExtras?: boolean;
  countedSeparately?: string[];
  locations?: string[];
  onSave: (data: { actualQuantity: number; note: string; location?: string }) => void;
}) {
  const multiple = locations.length > 1;
  const [location, setLocation] = useState(locations.find(room => !group.locationCounts?.some(row => row.location === room)) ?? locations[0] ?? '');
  const previous = multiple ? group.locationCounts?.find(row => row.location === location) : group.count;
  return <form className="space-y-3 rounded-md border bg-slate-50 p-3" onSubmit={event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const value = String(data.get('actualQuantity') ?? '').trim();
    const actualQuantity = Number(value);
    if (value && Number.isSafeInteger(actualQuantity) && actualQuantity >= 0) {
      onSave({ actualQuantity, note: String(data.get('note') ?? '').trim(), ...(multiple && { location }) });
    }
  }}>
    <fieldset disabled={disabled} className="grid gap-3">
      <legend className="mb-2 font-semibold">Ghi số lượng thực kiểm · {group.name}</legend>
      {multiple && <label className="text-sm">Phòng đang đếm<select className={countInput} value={location} onChange={e => setLocation(e.target.value)}>
        {locations.map(room => <option value={room} key={room}>{room}</option>)}</select></label>}
      <label className="block text-sm">Số lượng thực kiểm{multiple ? ' tại phòng đã chọn' : group.equipmentCodes.length > 1 && ' của cả nhóm'}
        <input key={location} autoFocus required name="actualQuantity" type="number" min={0} step={1} max={Number.MAX_SAFE_INTEGER}
          defaultValue={previous?.actualQuantity ?? ''} className={countInput} />
      </label>
      {hasExtras && <p className="text-sm">Các tài sản đã ghi ở mục Ngoài sổ được tính riêng.</p>}
      {countedSeparately.length > 0 && <p className="text-sm">Bỏ các mã đã tính riêng khi nhập số lượng của nhóm: {countedSeparately.join(', ')}.</p>}
      <label className="block text-sm">Ghi chú kiểm đếm (nếu có)
        <textarea key={location} name="note" defaultValue={previous?.note} maxLength={3000} className={countInput + ' min-h-16 py-2'} />
      </label>
    </fieldset>
    <div className="flex flex-wrap gap-2">
      <button disabled={disabled} type="submit" className={saveButton}>Lưu số lượng</button>
      <button disabled={disabled} type="button" className={countButton} onClick={onCancel}>Hủy</button>
    </div>
  </form>;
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
      const actualQuantity = Number(form.get('actualQuantity'));
      if (equipmentCode && actualQuantity !== 1) {
        const quantityInput = event.currentTarget.elements.namedItem('actualQuantity') as HTMLInputElement;
        quantityInput.setCustomValidity('Tài sản có mã tem riêng phải có số lượng là 1.');
        quantityInput.reportValidity();
        quantityInput.setCustomValidity('');
        return;
      }
      if (inspectorName && equipmentName && Number.isSafeInteger(actualQuantity) && actualQuantity >= 1) {
        onSave({ inspectorName, equipmentName, equipmentCode, actualQuantity, note });
      }
    }}>
      <fieldset disabled={disabled} className="grid gap-3 sm:grid-cols-2">
        <legend className="mb-2 font-semibold">{entry ? 'Sửa dòng ngoài sổ' : 'Ghi nhận tài sản ngoài sổ'}</legend>
        <InspectorField user={user} savedName={entry?.inspectorName} inspectorNames={inspectorNames} />
        <label className="text-sm">Tên tài sản
          <input autoFocus required pattern=".*\S.*" name="equipmentName" maxLength={500} defaultValue={entry?.equipmentName} className={countInput} />
        </label>
        <label className="text-sm">Số lượng thực kiểm
          <input required name="actualQuantity" type="number" step={1} min={1} max={Number.MAX_SAFE_INTEGER}
            defaultValue={entry ? entry.actualQuantity ?? 1 : ''} className={countInput} />
        </label>
        {entry?.equipmentCode && <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={editTag} onChange={event => setEditTag(event.target.checked)} /> Thay đổi mã tem đã lưu
        </label>}
        {(!entry?.equipmentCode || editTag) && <label className="text-sm">{entry?.equipmentCode ? 'Mã tem mới (để trống để xóa mã đã lưu)' : 'Mã ghi trên tem (nếu có)'}
          <input name="equipmentCode" maxLength={200} className={countInput} />
        </label>}
        <label className="text-sm sm:col-span-2">Ghi chú hoặc vị trí (nếu có)
          <textarea name="note" maxLength={3000} defaultValue={entry?.note} className={countInput + ' min-h-20 py-2'} />
        </label>
      </fieldset>
      <div className="mt-3 flex flex-wrap gap-2">
        <button disabled={disabled} type="submit" className={saveButton}>Lưu tài sản ngoài sổ</button>
        <button disabled={disabled} type="button" className={countButton} onClick={onCancel}>Hủy</button>
      </div>
    </form>
  );
}
