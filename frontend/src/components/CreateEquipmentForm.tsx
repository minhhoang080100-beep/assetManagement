import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import api from '../lib/api';
import { getErrorMessage } from '../lib/errors';
import { EQUIPMENT_TYPE_MAP } from '../lib/constants';
import { getDepartmentSite, siteNames, type AssetSite } from '../lib/assetSites';
import type { Equipment } from '../lib/types';
import type { EquipmentDepartmentOption } from './EquipmentDepartmentCodes';

interface Props {
  site: AssetSite | null;
  preferredDepartment: string;
  departments: EquipmentDepartmentOption[];
  loading: boolean;
  failed: boolean;
  retry: () => void;
  onCancel: () => void;
}

const control = 'mt-1 block min-h-11 w-full rounded-md border bg-background px-3 text-sm';

export default function CreateEquipmentForm({ site, preferredDepartment, departments, loading, failed, retry, onCancel }: Props) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const choices = departments.filter(row => row.prefix && (!site || getDepartmentSite(row.department) === site));
  const [chosenDepartment, setChosenDepartment] = useState<string | null>(null);
  const department = chosenDepartment ?? (choices.some(row => row.department === preferredDepartment)
    ? preferredDepartment : choices.length === 1 ? choices[0].department : '');
  const [name, setName] = useState('');
  const [typeCode, setTypeCode] = useState('');
  const [specs, setSpecs] = useState('');
  const [purchaseYear, setPurchaseYear] = useState('');
  const [price, setPrice] = useState('');
  const [requestId] = useState(() => crypto.randomUUID());
  const creation = useMutation({
    mutationFn: () => api.post<Equipment>('/api/equipments', {
      requestId, name: name.trim(), typeCode, department, specs: specs.trim(),
      ...(purchaseYear && { purchaseYear: Number(purchaseYear) }), ...(price && { price: Number(price) }),
    }),
    onSuccess: asset => {
      void client.invalidateQueries({ queryKey: ['equipments'] });
      void client.invalidateQueries({ queryKey: ['inventory-departments'] });
      void client.invalidateQueries({ queryKey: ['inventory-condition-drafts', 2026] });
      toast.success('Đã thêm thiết bị ' + asset.code);
      navigate('/equipment/' + encodeURIComponent(asset.code), { replace: true });
    },
  });
  const canSave = !loading && !failed && name.trim() && typeCode && choices.some(row => row.department === department);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (canSave && !creation.isPending) creation.mutate();
  }

  return <section className="mx-auto max-w-2xl space-y-4">
    <button type="button" className="min-h-11 text-sm font-medium text-primary underline" disabled={creation.isPending} onClick={onCancel}>Quay lại danh mục thiết bị</button>
    <h1 className="text-2xl font-bold">Thêm thiết bị{site && ' · ' + siteNames[site]}</h1>
    <p className="text-sm text-muted-foreground">Mỗi hồ sơ là một thiết bị. Khi lưu, hệ thống cấp mã theo phòng ban và mở hồ sơ để anh/chị ghi đánh giá hoặc in tem QR.</p>
    <form onSubmit={submit} className="space-y-5 rounded-xl border bg-card p-4 sm:p-6">
      <fieldset disabled={creation.isPending} className="grid gap-4 sm:grid-cols-2">
        <label className="text-sm font-medium sm:col-span-2">Tên thiết bị *
          <input required maxLength={200} className={control} value={name} onChange={e => setName(e.target.value)} placeholder="Ví dụ: Máy in Canon LBP 2900" />
        </label>
        <label className="text-sm font-medium">Phòng ban quản lý *
          <select required className={control} value={department} onChange={e => setChosenDepartment(e.target.value)}>
            <option value="">{loading ? 'Đang tải phòng ban…' : 'Chọn phòng ban cấp mã'}</option>
            {choices.map(row => <option key={row.department} value={row.department}>{row.department}</option>)}
          </select>
        </label>
        <label className="text-sm font-medium">Loại thiết bị *
          <select required className={control} value={typeCode} onChange={e => setTypeCode(e.target.value)}>
            <option value="">Chọn loại thiết bị</option>
            {Object.entries(EQUIPMENT_TYPE_MAP).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <label className="text-sm font-medium">Năm mua
          <input type="number" min={1990} max={2100} step="1" className={control} value={purchaseYear} onChange={e => setPurchaseYear(e.target.value)} />
        </label>
        <label className="text-sm font-medium">Đơn giá (đồng)
          <input type="number" min="0" step="any" className={control} value={price} onChange={e => setPrice(e.target.value)} />
        </label>
        <label className="text-sm font-medium sm:col-span-2">Đặc tính kỹ thuật
          <textarea rows={3} className={control + ' py-2'} value={specs} onChange={e => setSpecs(e.target.value)} placeholder="Cấu hình, kích thước hoặc đặc điểm nhận diện" />
        </label>
      </fieldset>
      {failed && <p role="alert" className="text-sm">Chưa tải được danh sách phòng ban. <button type="button" className="min-h-11 underline" onClick={retry}>Tải lại</button></p>}
      {!loading && !failed && !choices.length && <p role="status" className="text-sm">Chưa có phòng ban được cấp mã trong phạm vi này. Hãy đăng ký tiền tố tại mục Mã phòng ban trong danh mục thiết bị.</p>}
      {creation.isError && <p role="alert" className="text-sm text-destructive">{getErrorMessage(creation.error, 'Chưa lưu được thiết bị.')}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={!canSave || creation.isPending} className="min-h-11 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-50">{creation.isPending ? 'Đang lưu…' : 'Lưu và mở hồ sơ thiết bị'}</button>
        <button type="button" disabled={creation.isPending} className="min-h-11 rounded-md border px-4 text-sm font-medium" onClick={onCancel}>Hủy</button>
      </div>
    </form>
  </section>;
}
