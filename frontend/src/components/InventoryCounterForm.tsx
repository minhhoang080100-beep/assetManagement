import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import api from '../lib/api';
import type { InventoryCounter, InventoryCounterCandidate } from '../lib/types';
import { countButton, countInput, saveButton } from './InventoryCountForms';

interface Props {
  assigned: InventoryCounter[];
  busy: boolean;
  outdated: boolean;
  onCancel: () => void;
  onSave: (counters: { userId: string; identityVersion: number }[], reason: string) => void;
}

type CounterIdentity = Pick<InventoryCounter, 'identityVersion' | 'fullName' | 'department'>;
function sameIdentity(left: CounterIdentity, right: CounterIdentity) {
  return left.identityVersion === right.identityVersion && left.fullName === right.fullName && left.department === right.department;
}

export default function InventoryCounterForm({ assigned, busy, outdated, onCancel, onSave }: Props) {
  const [selected, setSelected] = useState(assigned);
  const selectedIds = selected.map(person => person.userId);
  const [search, setSearch] = useState('');
  const [reason, setReason] = useState('');
  const directory = useQuery({
    queryKey: ['inventory-counter-candidates'],
    queryFn: () => api.get<InventoryCounterCandidate[]>('/api/inventory/counters'),
  });
  const candidates = directory.data ?? [];
  const term = search.trim().toLocaleLowerCase('vi');
  const matches = candidates.filter(person =>
    [person.fullName, person.username, person.department].some(value => value.toLocaleLowerCase('vi').includes(term)));
  const unavailable = directory.isSuccess
    ? selected.filter(person => !candidates.some(candidate => candidate._id === person.userId)) : [];
  const changedIdentity = candidates.filter(candidate => selected.some(person =>
    person.userId === candidate._id && !sameIdentity(person, candidate)));
  const changed = selected.length !== assigned.length || assigned.some(person =>
    !selected.some(next => next.userId === person.userId && sameIdentity(person, next)));
  const locked = busy || outdated;
  const canSave = directory.isSuccess && changed && !locked && unavailable.length === 0 && changedIdentity.length === 0 && !!reason.trim();
  function toggle(person: InventoryCounter) {
    setSelected(current => current.some(value => value.userId === person.userId)
      ? current.filter(value => value.userId !== person.userId) : [...current, person]);
  }

  return <form aria-label="Phân công người kiểm đếm" className="space-y-3 rounded-md border bg-slate-50 p-3"
    onSubmit={event => {
      event.preventDefault();
      if (canSave) onSave(candidates.filter(person => selectedIds.includes(person._id))
        .map(person => ({ userId: person._id, identityVersion: person.identityVersion })), reason.trim());
    }}>
    <label className="block text-sm font-medium">Tìm theo họ tên, tài khoản hoặc đơn vị
      <input type="search" className={countInput} value={search} disabled={locked} onChange={event => setSearch(event.target.value)} />
    </label>
    {directory.isPending && <p role="status" className="text-sm">Đang tải danh sách người kiểm đếm…</p>}
    {directory.isError && <div role="alert" className="text-sm">
      Không tải được danh sách người kiểm đếm. <button type="button" className={countButton}
        disabled={directory.isFetching} onClick={() => void directory.refetch()}>Thử lại</button>
    </div>}
    {directory.isSuccess && <>
      <fieldset disabled={locked} className="max-h-64 overflow-y-auto rounded-md border bg-white px-3">
        <legend className="sr-only">Chọn người kiểm đếm cho biên bản này</legend>
        {matches.map(person => <label key={person._id} className="flex min-h-11 cursor-pointer items-start gap-3 border-b py-2 text-sm last:border-0">
          <input type="checkbox" className="mt-1 size-4 shrink-0" checked={selectedIds.includes(person._id)}
            onChange={() => toggle({ ...person, userId: person._id })} />
          <span className="min-w-0 break-words"><strong>{person.fullName}</strong> ({person.username})
            <span className="block text-muted-foreground">{person.department}</span></span>
        </label>)}
        {candidates.length === 0
          ? <p className="py-3 text-sm">Chưa có nhân viên hoặc quản lý đơn vị đủ điều kiện. Quản trị viên cần xác nhận tài khoản đích danh đang hoạt động trong mục Tài khoản.</p>
          : matches.length === 0 && <p className="py-3 text-sm">Không tìm thấy người phù hợp. Hãy thử tên, tài khoản hoặc đơn vị khác.</p>}
      </fieldset>
      {unavailable.length > 0 && <fieldset disabled={locked} className="text-sm">
        <legend>Tài khoản hiện không đủ điều kiện kiểm đếm. Bỏ chọn để lưu.</legend>
        {unavailable.map(person => <label key={person.userId} className="flex min-h-11 items-center gap-2">
          <input type="checkbox" checked onChange={() => toggle(person)} />
          {person.fullName} ({person.username})
        </label>)}
      </fieldset>}
      {changedIdentity.length > 0 && <div className="space-y-2 text-sm text-amber-800">
        <p>Tài khoản đã thay đổi kể từ khi được chọn. Đối chiếu người đang sử dụng trước khi xác nhận lại, hoặc bỏ chọn để thu hồi.</p>
        {changedIdentity.map(person => <button key={person._id} type="button" className={countButton} disabled={locked}
          onClick={() => setSelected(current => current.map(value => value.userId === person._id ? { ...person, userId: person._id } : value))}>
          Xác nhận lại {person.fullName} ({person.username}) · {person.department}
        </button>)}
      </div>}
      <p className="text-sm" role="status">Đã chọn {selected.length} người.</p>
      <label className="block text-sm font-medium">Lý do hoặc căn cứ thay đổi phân công (bắt buộc)
        <textarea className={countInput} value={reason} required maxLength={500} disabled={locked} rows={2}
          onChange={event => setReason(event.target.value)} />
      </label>
    </>}
    <div className="flex flex-wrap gap-2">
      <button type="submit" className={saveButton} disabled={!canSave}>Lưu phân công</button>
      <button type="button" className={countButton} disabled={busy} onClick={onCancel}>Hủy</button>
    </div>
  </form>;
}
