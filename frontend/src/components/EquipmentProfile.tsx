import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { NavLink } from 'react-router-dom';
import toast from 'react-hot-toast';
import api from '../lib/api';
import { EQUIPMENT_TYPE_MAP } from '../lib/constants';
import { equipmentProfileOn, equipmentTypeCode, type ProfileFact } from '../lib/equipmentProfile';
import { formatVietnamDateInput } from '../lib/storedDate';
import { getErrorMessage } from '../lib/errors';
import type { AssetLocation, Equipment, UploadResponse } from '../lib/types';
import AttachmentLink from './AttachmentLink';

type Template = {
  commonFields: Record<string, string>;
  fieldsByType: Record<string, Record<string, string>>;
  rootFields: Array<'purchaseYear' | 'price' | 'supplier' | 'warrantyUntil' | 'accessories' | 'specs'>;
};
type Profile = NonNullable<Equipment['assetProfile']>;
type ComponentRef = Pick<Equipment, 'code' | 'name' | 'department' | 'status'>;
type Tag = NonNullable<Profile['tagStatus']>;
const tags: Record<Tag, string> = {
  UNTAGGED: 'Chưa dán tem', PRINTED: 'Đã in, chờ dán', VERIFIED: 'Đã đối chiếu tem trên thiết bị', REPRINT: 'Tem hỏng hoặc cần in lại',
};
const inputClass = 'mt-1 w-full min-h-11 rounded-md border bg-background px-3 py-2 text-sm';
const buttonClass = 'inline-flex min-h-11 items-center justify-center rounded-md border px-3 text-sm font-medium disabled:opacity-50';
const localDate = (date: string) => date ? new Date(date).toLocaleDateString('vi-VN') : '';

function currentValue(asset: Equipment, template: Template, key: string): string {
  const root = template.rootFields.find(field => field === key);
  const value = root ? asset[root] : asset.assetProfile?.values?.[key];
  if (value == null) return '';
  return key === 'warrantyUntil' ? String(value).slice(0, 10) : String(value);
}

function ProfileEditor({ asset, template, onClose }: { asset: Equipment; template: Template; onClose: () => void }) {
  const client = useQueryClient();
  const [typeCode, setTypeCode] = useState(equipmentTypeCode(asset));
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [tagStatus, setTagStatus] = useState<Tag | ''>('');
  const [scannedCode, setScannedCode] = useState('');
  const [assessment, setAssessment] = useState('REPORTED');
  const [source, setSource] = useState('');
  const [observedOn, setObservedOn] = useState(() => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }));
  const [locationId, setLocationId] = useState('');
  const locations = useQuery({ queryKey: ['asset-locations', observedOn, 'active'],
    enabled: tagStatus === 'VERIFIED' && Boolean(observedOn),
    queryFn: () => api.get<AssetLocation[]>('/api/equipments/locations/directory?on=' + encodeURIComponent(observedOn)) });
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const fields = { ...template.commonFields, ...template.fieldsByType[typeCode] };
  const setValue = (key: string, value: string) => setEdits(previous => ({ ...previous, [key]: value }));
  const changedType = typeCode !== equipmentTypeCode(asset);
  const loseFields = changedType && Object.keys(template.fieldsByType[equipmentTypeCode(asset)] || {})
    .some(key => !Object.hasOwn(fields, key) && currentValue(asset, template, key));

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError('');
    if (files.some(file => file.size > 5 * 1024 * 1024) || files.length + (asset.assetProfile?.photos?.length || 0) > 12) {
      setError('Mỗi ảnh tối đa 5 MB. Mỗi hồ sơ lưu tối đa 12 ảnh.');
      return;
    }
    if (loseFields && !window.confirm('Đổi loại sẽ chuyển thông số riêng của loại cũ vào lịch sử. Tiếp tục?')) return;
    setBusy(true);
    try {
      const photos: string[] = [];
      for (const file of files) {
        const form = new FormData();
        form.append('file', file);
        photos.push((await api.upload<UploadResponse>('/api/upload', form)).url);
      }
      const values = Object.fromEntries(Object.entries(edits).filter(([key]) =>
        Object.hasOwn(fields, key) && (key !== 'tagLocation' || tagStatus === 'VERIFIED')));
      if (tagStatus === 'VERIFIED') values.tagLocation = (edits.tagLocation ?? currentValue(asset, template, 'tagLocation')).trim();
      const updated = await api.put<Equipment>(`/api/equipments/${encodeURIComponent(asset.code)}/profile`, {
        expectedRevision: asset.assetProfile?.revision || 0, typeCode, values, assessment, source, observedOn, photos,
        ...(tagStatus ? { tagStatus, scannedCode } : {}), ...(tagStatus === 'VERIFIED' && locationId ? { locationId } : {}),
      });
      client.setQueryData(['equipments', asset.code], updated);
      await Promise.all([
        client.invalidateQueries({ queryKey: ['equipments'] }),
        client.invalidateQueries({ queryKey: ['equipment-components'] }),
      ]);
      toast.success('Đã lưu hồ sơ và căn cứ cập nhật.');
      onClose();
    } catch (failure) {
      setError(getErrorMessage(failure, 'Không thể lưu hồ sơ.'));
    } finally { setBusy(false); }
  }

  function renderField(key: string, label: string) {
    const date = ['handoverOn', 'inServiceOn', 'warrantyUntil', 'lastService'].includes(key);
    const number = ['purchaseYear', 'price', 'ports', 'pageCount'].includes(key);
    return <div key={key} className="text-sm"><label>{label}
      <input className={inputClass} type={date ? 'date' : number ? 'number' : 'text'} step={key === 'price' ? 'any' : undefined}
        min={key === 'purchaseYear' ? 1990 : number ? 0 : undefined} max={key === 'purchaseYear' ? 2100 : undefined}
        maxLength={600} value={edits[key] ?? currentValue(asset, template, key)} onChange={event => setValue(key, event.target.value)} /></label>
      {currentValue(asset, template, key) && <label className="mt-1 inline-flex min-h-11 items-center gap-2 text-xs text-muted-foreground">
        <input type="checkbox" aria-label={`Xác minh lại ${label}`} checked={Object.hasOwn(edits, key)}
          onChange={event => {
            if (event.target.checked) setValue(key, currentValue(asset, template, key));
            else setEdits(previous => { const next = { ...previous }; delete next[key]; return next; });
          }} />Ghi nhận lại trường này
      </label>}
    </div>;
  }

  return <form onSubmit={save} className="space-y-5" aria-label="Cập nhật hồ sơ thiết bị">
    <fieldset disabled={busy} className="space-y-5">
      <label className="block text-sm font-medium">Loại thiết bị
        <select className={inputClass} value={typeCode} onChange={e => setTypeCode(e.target.value)}>
          {Object.entries(EQUIPMENT_TYPE_MAP).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
        </select>
      </label>
      <fieldset><legend className="mb-2 font-medium">Nhận diện, mua sắm và hiện trạng</legend>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {Object.entries(template.commonFields).filter(([key]) => !['tagLocation', 'locationId'].includes(key)).map(([key, label]) => renderField(key, label))}
        </div>
      </fieldset>
      <fieldset><legend className="mb-2 font-medium">Thông số {EQUIPMENT_TYPE_MAP[typeCode]?.toLocaleLowerCase('vi')}</legend>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {Object.entries(template.fieldsByType[typeCode] || {}).map(([key, label]) => renderField(key, label))}
        </div>
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm">Ghi nhận về tem QR
          <select className={inputClass} value={tagStatus} onChange={event => {
            const value = event.target.value as Tag | ''; setTagStatus(value);
            if (value === 'VERIFIED') setAssessment('VERIFIED');
          }}><option value="">Giữ thông tin tem hiện tại</option>
            {Object.entries(tags).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="text-sm">Thêm ảnh toàn cảnh, nhãn máy hoặc hiện trạng
          <input className={inputClass} type="file" multiple accept="image/png,image/jpeg,image/webp,image/gif" onChange={e => setFiles(Array.from(e.target.files || []))} />
        </label>
        {tagStatus === 'VERIFIED' && <>
          <label className="text-sm">Mã trên tem hoặc liên kết vừa quét
            <input className={inputClass} required value={scannedCode} onChange={e => setScannedCode(e.target.value)} />
          </label>
          <label className="text-sm">Địa điểm trong danh mục
            <select className={inputClass} value={locationId} onChange={e => setLocationId(e.target.value)}>
              <option value="">Ghi vị trí chờ ghép danh mục</option>
              {(locations.data || []).map(row => <option key={row.id} value={row.id}>{row.id} · {row.label}</option>)}
            </select>
          </label>
          {locations.isError && <p role="alert">Không tải được danh mục địa điểm. <button type="button" className={buttonClass} onClick={() => void locations.refetch()}>Thử lại</button></p>}
          {!locationId && <label className="text-sm">Vị trí thực thấy
            <input className={inputClass} required maxLength={600} value={edits.tagLocation ?? currentValue(asset, template, 'tagLocation')} onChange={e => setValue('tagLocation', e.target.value)} />
          </label>}
        </>}
        <label className="text-sm">Nguồn của thông tin vừa ghi
          <input className={inputClass} required maxLength={300} placeholder="Nhãn máy, phiếu bàn giao số…" value={source} onChange={e => setSource(e.target.value)} />
        </label>
        <label className="text-sm">Ngày ghi nhận theo nguồn
          <input className={inputClass} type="date" required value={observedOn} onChange={e => { setObservedOn(e.target.value); setLocationId(''); }} />
        </label>
        <label className="text-sm">Mức xác minh
          <select className={inputClass} value={assessment} disabled={tagStatus === 'VERIFIED'} onChange={e => setAssessment(e.target.value)}>
            <option value="REPORTED">Đã khai, chờ đối chiếu</option><option value="VERIFIED">Đã xác minh</option>
          </select>
        </label>
      </div>
    </fieldset>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    <div className="flex flex-wrap gap-2"><button className={buttonClass + ' bg-primary text-white'} disabled={busy}>{busy ? 'Đang lưu…' : 'Lưu hồ sơ'}</button>
      <button type="button" className={buttonClass} disabled={busy} onClick={onClose}>Hủy chỉnh sửa</button>
    </div>
  </form>;
}

function recordedBy(entry: Pick<ProfileFact, 'username' | 'recordedAt' | 'reportedBy' | 'reportedByName'>) {
  if (entry.reportedBy) {
    const reporter = entry.reportedByName ? `${entry.reportedByName} (${entry.reportedBy})` : entry.reportedBy;
    return `Người cung cấp · ${reporter}. HCTH xác nhận · ${entry.username}, ngày ${localDate(entry.recordedAt)}`;
  }
  return `${entry.username} ghi ngày ${localDate(entry.recordedAt)}`;
}

function HistoricalProfile({ changes, day, template }: { changes: NonNullable<Profile['changes']>; day: string; template: Template }) {
  const { facts, components, photos } = equipmentProfileOn(changes, day);
  const type = facts.get('typeCode')?.value;
  const fields = {
    typeCode: 'Loại thiết bị', tagStatus: 'Tem QR', ...template.commonFields,
    ...(type ? template.fieldsByType[type] : {}),
  } as Record<string, string>;
  const allLabels = Object.assign({}, ...Object.values(template.fieldsByType));
  for (const key of facts.keys()) if (!fields[key]) fields[key] = allLabels[key] || key;
  const explain = (fact: ProfileFact) =>
    `${fact.assessment === 'VERIFIED' ? 'Đã xác minh' : 'Chờ đối chiếu'} · ${fact.source} · quan sát ${localDate(fact.observedOn)} · ${recordedBy(fact)}`;
  if (!facts.size && !components.size && !photos.size) {
    return <p role="status" className="rounded border p-3 text-sm">Chưa có bằng chứng hồ sơ cho ngày {localDate(day)} trong phạm vi được xem.</p>;
  }
  return <div className="space-y-3"><h3 className="font-semibold">Hồ sơ tại ngày {localDate(day)}</h3>
    <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{Object.entries(fields).map(([key, label]) => {
      const fact = facts.get(key);
      const value = fact && (key === 'tagStatus' ? tags[fact.value as Tag] : key === 'typeCode' ? EQUIPMENT_TYPE_MAP[fact.value] : fact.value);
      return <div key={key} className="min-w-0 rounded border p-2 text-sm"><dt className="text-muted-foreground">{label}</dt>
        <dd className="break-words font-medium">{value || (fact ? 'Đã ghi nhận chưa rõ' : 'Chưa có căn cứ')}</dd>
        {fact && <dd className="text-xs text-muted-foreground">{explain(fact)}</dd>}
      </div>;
    })}</dl>
    <h4 className="text-sm font-medium">Liên kết thành phần có căn cứ đến ngày tra cứu</h4>
    {components.size ? <ul className="space-y-1 text-sm">{Array.from(components.values()).map(fact =>
      <li key={fact.value}><strong>{fact.value}</strong> · {explain(fact)}</li>)}</ul> : <p className="text-sm text-muted-foreground">Chưa ghi nhận thành phần đang gắn tại ngày này.</p>}
    {photos.size > 0 && <ul className="space-y-1">{Array.from(photos.values()).map((fact, index) => <li key={fact.value}>
      <AttachmentLink path={fact.value} label={`Ảnh hồ sơ ${index + 1}`} /><span className="text-xs text-muted-foreground">{explain(fact)}</span>
    </li>)}</ul>}
  </div>;
}

export default function EquipmentProfile({ asset, editable }: { asset: Equipment; editable: boolean }) {
  const template = useQuery({ queryKey: ['equipment-profile-fields'], queryFn: () => api.get<Template>('/api/equipments/profile/fields'), staleTime: Infinity });
  const group = useQuery({ queryKey: ['equipment-components', asset.code], queryFn: () =>
    api.get<{ parent: ComponentRef | null; components: ComponentRef[] }>(`/api/equipments/${encodeURIComponent(asset.code)}/components`) });
  const [editing, setEditing] = useState<Equipment | null>(null);
  const [historicalDay, setHistoricalDay] = useState('');
  const changes = [...(asset.assetProfile?.changes || [])].reverse();
  const lastEvidence = equipmentProfileOn(asset.assetProfile?.changes || [], formatVietnamDateInput()).facts;
  const tag = asset.assetProfile?.tagStatus;
  const photos = [...new Set([...(asset.assetProfile?.photos || []), ...(asset.images || [])])];
  return <section className="space-y-4 rounded-xl border bg-card p-4 sm:p-6">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-lg font-semibold">Hồ sơ chi tiết từng thiết bị</h2>
      {editable && !editing && !historicalDay && template.data && <button className={buttonClass} onClick={() => setEditing(asset)}>Cập nhật hồ sơ và tem</button>}
    </div>
    {!editing && <div className="flex flex-wrap items-end gap-2">
      <label className="text-sm">Tra cứu hồ sơ theo ngày<input className={inputClass} type="date" max={formatVietnamDateInput()} value={historicalDay}
        onChange={e => { if (e.target.validity.valid) setHistoricalDay(e.target.value); }} /></label>
      {historicalDay && <button className={buttonClass} type="button" onClick={() => setHistoricalDay('')}>Xem hồ sơ hiện tại</button>}
    </div>}
    {template.isError && <div role="alert" className="text-sm">Chưa tải được mẫu hồ sơ. <button type="button" onClick={() => void template.refetch()} className={buttonClass}>Thử lại</button></div>}
    {template.isLoading && <p role="status">Đang tải mẫu hồ sơ…</p>}
    {historicalDay && template.data && <HistoricalProfile changes={asset.assetProfile?.changes || []} day={historicalDay} template={template.data} />}
    {editing && template.data ? <ProfileEditor asset={editing} template={template.data} onClose={() => setEditing(null)} /> : !historicalDay && template.data && <>
      <p className="text-sm">Tem QR · <strong>{tag ? tags[tag] : 'Chưa có ghi nhận'}</strong></p>
      {group.isError && <p role="alert" className="text-sm">Chưa tải được danh sách thành phần. <button className={buttonClass} onClick={() => void group.refetch()}>Thử lại</button></p>}
      {group.data?.parent && <p className="text-sm">Thuộc bộ thiết bị · <NavLink className="text-primary underline" to={`/equipment/${encodeURIComponent(group.data.parent.code)}`}>{group.data.parent.name} ({group.data.parent.code})</NavLink></p>}
      {Boolean(group.data?.components.length) && <div><h3 className="text-sm font-medium">Thiết bị có mã riêng trong bộ</h3>
        <ul>{group.data?.components.map(component => <li key={component.code}>
          <NavLink className="inline-flex min-h-11 items-center text-sm text-primary underline" to={`/equipment/${encodeURIComponent(component.code)}`}>{component.name} ({component.code}) · {component.department}</NavLink>
        </li>)}</ul></div>}
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {Object.entries({ ...template.data.commonFields, ...template.data.fieldsByType[equipmentTypeCode(asset)] }).flatMap(([key, label]) => {
          const value = currentValue(asset, template.data, key);
          if (!value) return [];
          const entry = lastEvidence.get(key);
          return [<div key={key} className="min-w-0 rounded border p-3 text-sm"><dt className="text-muted-foreground">{label}</dt>
            <dd className="break-words font-medium">{value}</dd><dd className="mt-1 text-xs text-muted-foreground">
              {entry ? `${entry.assessment === 'VERIFIED' ? 'Đã xác minh' : 'Chờ đối chiếu'} · ${entry.source} · ${localDate(entry.observedOn)}` : 'Chưa có căn cứ xác minh trong hồ sơ'}
            </dd></div>];
        })}
      </dl>
      <div className="flex flex-wrap gap-2">{photos.map((path, i) => <AttachmentLink key={path} path={path} label={`Mở ảnh thiết bị ${i + 1}`} />)}</div>
      {changes.length > 0 && <details><summary className="cursor-pointer font-medium">Lịch sử thông tin và xác minh ({changes.length})</summary>
        <ul className="mt-3 space-y-3 text-sm">{changes.map((entry, i) => <li className="rounded border p-3" key={`${entry.recordedAt}-${i}`}>
          <p className="font-medium">{localDate(entry.observedOn)} · {entry.source} · {entry.assessment === 'VERIFIED' ? 'Đã xác minh' : 'Chờ đối chiếu'}</p>
          <p className="text-xs text-muted-foreground">{recordedBy(entry)}</p>
          {entry.fields.map((field, j) => {
            const key = field.key;
            const label = template.data.commonFields[key] || Object.values(template.data.fieldsByType).find(fields => fields[key])?.[key]
              || ({ photo: 'Ảnh nhận diện', tagStatus: 'Tem QR', typeCode: 'Loại thiết bị', component: 'Mã thiết bị thành phần' } as Record<string, string>)[key] || key;
            const fmt = (value: string) => (key === 'tagStatus' ? tags[value as Tag] : key === 'typeCode' ? EQUIPMENT_TYPE_MAP[value] : value) || 'Chưa xác định';
            const change = key === 'photo'
              ? (field.before === field.after ? 'Đã xác nhận lại ảnh' : 'Đã bổ sung ảnh')
              : `${fmt(field.before)} → ${fmt(field.after)}`;
            return <p key={`${key}-${j}`}>{label} · {change}</p>;
          })}
        </li>)}</ul>
      </details>}
    </>}
  </section>;
}
