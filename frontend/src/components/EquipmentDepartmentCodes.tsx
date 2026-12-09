import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import api from '../lib/api';
import { DEPARTMENTS } from '../lib/constants';
import { getErrorMessage } from '../lib/errors';

export type EquipmentDepartmentOption = { department: string; prefix?: string };
export const departmentCodesPath = '/api/equipments/departments/codes';
const inputClass = 'mt-1 block min-h-11 w-full rounded-md border bg-background px-3';

export default function EquipmentDepartmentCodes({ rows, unavailable, onRetry }: {
  rows: EquipmentDepartmentOption[];
  unavailable: boolean;
  onRetry: () => void;
}) {
  const [selected, setSelected] = useState('');
  const [unit, setUnit] = useState('');
  const [abbreviation, setAbbreviation] = useState('');
  const [notice, setNotice] = useState('');
  const client = useQueryClient();
  const row = rows.find(option => option.department === selected);
  const knownUnit = DEPARTMENTS.find(group => selected.toLocaleLowerCase('vi').startsWith(group.group.toLocaleLowerCase('vi') + ' - '))?.group;
  const mutation = useMutation({
    mutationFn: () => api.post<EquipmentDepartmentOption>(departmentCodesPath, { department: selected, unit: knownUnit || unit, abbreviation }),
    onSuccess: async saved => {
      setNotice(`Đã đăng ký ${saved.prefix} cho ${saved.department}.`);
      await client.invalidateQueries({ queryKey: ['equipment-department-codes'] });
    },
  });
  return <details className="rounded-lg border bg-card px-4">
    <summary className="cursor-pointer py-3 text-sm font-semibold">Mã phòng ban</summary>
    <div className="max-w-lg space-y-3 pb-4 text-sm">
      {unavailable ? <button type="button" className="min-h-11 underline" onClick={onRetry}>Tải lại danh mục mã phòng ban</button> :
        <label className="block">Phòng ban quản lý trên sổ
          <select className={inputClass} value={selected} onChange={e => {
            setSelected(e.target.value); setUnit(''); setAbbreviation(''); setNotice(''); mutation.reset();
          }} disabled={mutation.isPending}>
            <option value="">Chọn phòng ban</option>
            {rows.map(option => <option key={option.department} value={option.department}>{option.department}{option.prefix ? '' : ' · Chưa có mã'}</option>)}
          </select>
        </label>}
      {row?.prefix && <p>Tiền tố trên tem <strong className="font-mono">{row.prefix}</strong></p>}
      {row && !row.prefix && <form className="space-y-3" onSubmit={e => { e.preventDefault(); setNotice(''); mutation.mutate(); }}>
        <label className="block">Đơn vị cấp mã
          <select className={inputClass} required disabled={Boolean(knownUnit) || mutation.isPending} value={knownUnit || unit} onChange={e => setUnit(e.target.value)}>
            <option value="">Chọn đơn vị</option>
            {DEPARTMENTS.map(group => <option key={group.group} value={group.group}>{group.group}</option>)}
          </select>
        </label>
        <label className="block">Mã viết tắt của phòng ban
          <input className={inputClass} required pattern="[A-Z0-9]{1,12}" maxLength={12} placeholder="Ví dụ KTH" value={abbreviation}
            disabled={mutation.isPending} onChange={e => setAbbreviation(e.target.value.toUpperCase())} />
        </label>
        <button type="submit" disabled={mutation.isPending} className="min-h-11 rounded-md border px-4 font-medium">
          {mutation.isPending ? 'Đang đăng ký…' : 'Đăng ký mã phòng ban'}
        </button>
      </form>}
      {mutation.isError && <p role="alert" className="text-destructive">{getErrorMessage(mutation.error, 'Chưa đăng ký được mã phòng ban.')}</p>}
      {notice && <p role="status">{notice}</p>}
    </div>
  </details>;
}
