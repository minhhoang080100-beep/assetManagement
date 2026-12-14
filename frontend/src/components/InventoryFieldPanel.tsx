import { useState } from 'react';
import type { InventoryAudit, InventoryFieldObservation } from '../lib/types';
import { inventoryTagCode, matchesInventoryTag } from '../lib/inventoryDeviceNames';
import { countButton, countInput, saveButton } from './InventoryCountForms';
import InventoryQrCamera from './InventoryQrCamera';
import api from '../lib/api';
import { getErrorMessage } from '../lib/errors';
import AttachmentLink from './AttachmentLink';
import { useQuery } from '@tanstack/react-query';

export type FieldEditor = { kind: 'field'; code?: string } | { kind: 'observe'; tag?: string } | { kind: 'resolve'; entry: InventoryFieldObservation };
interface FieldProps {
  audit: InventoryAudit;
  reports: InventoryAudit[];
  editor: FieldEditor | null;
  editable: boolean;
  manage: boolean;
  blocked: boolean;
  disabled: boolean;
  onEdit: (value: FieldEditor | null) => void;
  onSave: (request: { method: 'put' | 'post'; suffix: string; body: object; message: string }) => void;
}

const labels = { pending: 'Chờ đối chiếu', matched: 'Đã ghép hồ sơ', extra: 'Đã xác nhận ngoài sổ', excluded: 'Đã giải trình' };
const required = { required: true, pattern: '.*\\S.*', className: countInput };
const text = (data: FormData, key: string) => String(data.get(key) ?? '').trim();

function FieldForm({ audit, editor, disabled, onEdit, onSave }: FieldProps) {
  const initialCode = editor?.kind === 'field' ? editor.code ?? '' : '';
  const [typedTag, setTag] = useState(editor?.kind === 'observe' ? editor.tag ?? '' : '');
  const [code, setCode] = useState(initialCode);
  const [method, setMethod] = useState<'tag' | 'evidence' | 'missing'>('tag');
  const [error, setError] = useState('');
  const [uploading, setUploading] = useState(false);
  const [photo, setPhoto] = useState('');
  const individual = audit.items.filter(item => item.countPolicy === 'individual');
  const observed = editor?.kind === 'observe';
  const exactTag = inventoryTagCode(typedTag);
  const taggedItem = individual.find(item => matchesInventoryTag(item, exactTag));
  const item = method === 'tag' ? taggedItem : individual.find(entry => entry.equipmentCode === code);
  return <form className="space-y-3 rounded-md border bg-slate-50 p-3" onSubmit={async event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const location = text(data, 'location'), evidence = text(data, 'evidence'), note = text(data, 'note');
    if (typedTag && (!exactTag || exactTag.length > 200)) { setError('Đường dẫn hoặc mã tem không hợp lệ.'); return; }
    if (observed) {
      const serial = text(data, 'serial');
      if (!serial && !exactTag && !evidence) { setError('Ghi một đặc điểm nhận biết khi thiết bị chưa có tem hoặc serial.'); return; }
      let path = photo;
      const file = data.get('photo');
      if (file instanceof File && file.size && !path) {
        if (file.size > 5 * 1024 * 1024) { setError('Ảnh tối đa 5 MB.'); return; }
        setUploading(true);
        try {
          const upload = new FormData();
          upload.append('file', file);
          path = (await api.upload<{ url: string }>('/api/upload', upload)).url;
          setPhoto(path);
        } catch (failure) { setError(getErrorMessage(failure, 'Không thể tải ảnh lên.')); return; }
        finally { setUploading(false); }
      }
      onSave({ method: 'post', suffix: '/field-observations', body: { location, equipmentName: text(data, 'name'), evidence: evidence || serial || exactTag,
        ...(serial && { serial }),
        ...(exactTag && { tag: exactTag }), ...(path && { photo: path }) }, message: 'Đã lưu ghi nhận chờ đối chiếu' });
    } else if (item) {
      onSave({ method: 'put', suffix: '/items/' + encodeURIComponent(item.equipmentCode) + '/field-result', body: {
        method, location, note, ...(method === 'tag' && { tag: exactTag }), ...(method === 'evidence' && { evidence }),
      }, message: 'Đã lưu kết quả kiểm theo chiếc' });
    }
  }}>
    <fieldset className="grid gap-2" disabled={disabled || uploading}>
      <legend className="pb-2 font-medium">{observed ? 'Ghi một thiết bị chờ đối chiếu' : 'Xác nhận từng máy tại phòng'}</legend>
      {!observed && <label>Cách nhận diện<select className={countInput} value={method} onChange={e => { setMethod(e.target.value as typeof method); setError(''); }}>
        <option value="tag">Đọc tem QR hoặc nhập mã trên tem</option>
        <option value="evidence">Chưa có tem, đã đối chiếu serial hoặc chứng từ</option>
        <option value="missing">Không tìm thấy máy theo danh mục</option>
      </select></label>}
      {(observed || method === 'tag') && <>
        <InventoryQrCamera onRead={value => { setTag(value); setError(''); }} />
        <label>Mã hoặc liên kết trên tem{observed && ' (nếu có)'}<input className={countInput} required={!observed} value={typedTag}
          onChange={e => { setTag(e.target.value); setError(''); }} maxLength={1500} /></label>
      </>}
      {observed && <label>Serial trên thiết bị (nếu có)<input name="serial" className={countInput} maxLength={200} /></label>}
      {observed ? <label>Tên thiết bị thực thấy<input {...required} name="name" maxLength={500} /></label>
        : method !== 'tag' ? <label>Thiết bị trong biên bản<select required className={countInput} value={code} onChange={e => setCode(e.target.value)}>
          <option value="">Chọn thiết bị</option>{individual.map(row => <option key={row.equipmentCode} value={row.equipmentCode}>
            {row.equipmentName} · {row.equipmentCode}{row.serial && ' · ' + row.serial}
          </option>)}
        </select></label> : null}
      {!observed && method === 'tag' && typedTag && !item && <div role="status" className="space-y-2">
        <p>Chưa khớp với thiết bị cần kiểm theo chiếc trong biên bản này.</p>
        <button type="button" className={countButton} onClick={() => onEdit({ kind: 'observe', tag: exactTag })}>Ghi nhận để HCTH đối chiếu</button>
      </div>}
      {!observed && item && <p role="status" className="text-sm font-medium">{item.equipmentName}{item.serial && ' · Serial ' + item.serial}
        {item.checkedAt && ' · Đã ghi ' + new Date(item.checkedAt).toLocaleString('vi-VN') + (item.observedLocation ? ' tại ' + item.observedLocation : '')}</p>}
      <label>Phòng, vị trí đã kiểm{audit.fieldLocations?.length
        ? <select required name="location" className={countInput} defaultValue={audit.fieldLocations.length === 1 ? audit.fieldLocations[0] : ''}>
          <option value="">Chọn nơi đang kiểm</option>{audit.fieldLocations.map(room => <option key={room}>{room}</option>)}</select>
        : <input {...required} name="location" maxLength={300} defaultValue={audit.department ?? ''} />}</label>
      {(observed || method === 'evidence') && <label>{observed ? 'Đặc điểm nhận biết (cần ghi khi thiếu cả tem và serial)' : 'Serial, số chứng từ hoặc đặc điểm đã đối chiếu'}
        <input {...required} required={!observed} name="evidence" maxLength={500} /></label>}
      {observed && <label>Ảnh nhận diện hoặc nhãn máy (nếu có)
        <input name="photo" type="file" accept="image/jpeg,image/png,image/webp,image/gif" className={countInput}
          onChange={() => { setPhoto(''); setError(''); }} /></label>}
      {uploading && <p role="status">Đang tải ảnh lên…</p>}
      {!observed && <label>{method === 'missing' ? 'Nơi đã tìm và thông tin cần đối chiếu' : 'Ghi chú (nếu có)'}
        <textarea className={countInput} name="note" required={method === 'missing'} maxLength={3000} /></label>}
      {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={saveButton} disabled={!observed && !item}>Lưu ghi nhận</button>
        <button type="button" className={countButton} onClick={() => onEdit(null)}>Hủy</button>
      </div>
    </fieldset>
  </form>;
}

function ResolutionForm({ audit, reports, entry, disabled, onEdit, onSave }: FieldProps & { entry: InventoryFieldObservation }) {
  const [outcome, setOutcome] = useState('matched');
  const [targetId, setTarget] = useState<string | null>(null);
  const [chosenCode, setCode] = useState<string | null>(null);
  const [correctTag, setCorrectTag] = useState(false);
  const campaignList = useQuery({ queryKey: ['inventory-campaigns'], enabled: Boolean(audit.campaignId),
    queryFn: () => api.get<{ _id: string; closedAt?: string; rooms: { reportId: string }[] }[]>('/api/inventory/campaigns') });
  const campaign = campaignList.data?.find(row => row._id === audit.campaignId);
  const activeIds = new Set(campaign?.closedAt ? [] : campaign?.rooms.map(room => room.reportId));
  const normalize = (value: string) => value.normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('vi');
  const eligible = reports.filter(report => report.fieldWorkflow && report.campaignId === audit.campaignId
    && (!audit.campaignId || report._id === audit._id || (activeIds.has(audit._id) && activeIds.has(report._id)))
    && normalize(report.period) === normalize(audit.period) && report.items.length > 0);
  const candidates = eligible.flatMap(report => report.items.filter(item => entry.tag ? matchesInventoryTag(item, entry.tag)
    : entry.serial && item.serial && normalize(entry.serial) === normalize(item.serial)).map(item => ({ report, item })));
  const exact = candidates.length === 1 ? candidates[0] : undefined;
  const target = eligible.find(report => report._id === (targetId ?? exact?.report._id ?? audit._id));
  const code = chosenCode ?? (target && exact?.report._id === target._id ? exact.item.equipmentCode : '');
  const selected = target?.items.find(item => item.equipmentCode === code);
  const requiresSerial = selected && selected.countPolicy !== 'individual' && !entry.tag && !entry.serial;
  const mismatchedTag = Boolean(entry.tag && selected && !matchesInventoryTag(selected, entry.tag));
  return <form className="rounded-md border bg-slate-50 p-3" onSubmit={event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    if (outcome === 'matched' && (!target || !code || (mismatchedTag && !correctTag))) return;
    onSave({ method: 'post', suffix: '/field-observations/' + entry._id + '/resolve', body: {
      outcome, reason: text(data, 'reason'), ...(outcome === 'matched' && target && {
        reportId: target._id, targetRevision: target.revision ?? 0, equipmentCode: text(data, 'equipmentCode'),
        ...(mismatchedTag && { tagCorrection: { observedTag: entry.tag, verifiedCode: code, evidence: text(data, 'correctionEvidence') } }),
        ...(requiresSerial && { verifiedSerial: text(data, 'verifiedSerial') }),
      }) }, message: 'Đã đối chiếu ghi nhận hiện trường' });
  }}>
    <fieldset disabled={disabled} className="grid gap-2">
      <legend className="pb-2 font-medium">Đối chiếu · {entry.equipmentName}</legend>
      <label>Kết luận<select className={countInput} value={outcome} onChange={e => setOutcome(e.target.value)}>
        <option value="matched">Ghép vào một thiết bị trong cùng kỳ</option>
        <option value="extra">Xác nhận một chiếc ngoài sổ</option>
        <option value="excluded">Đã tính ở nhóm khác, ghi trùng hoặc ngoài phạm vi</option>
      </select></label>
      {outcome === 'matched' && <>
        <p>Nơi thực thấy · {entry.location}{entry.serial && ' · Serial ' + entry.serial}</p>
        {audit.campaignId && campaignList.isError && <p role="alert">Chưa tải được danh sách biên bản hiện hành của kỳ. <button type="button" className={countButton}
          onClick={() => void campaignList.refetch()}>Tải lại</button></p>}
        <label>Biên bản của đơn vị quản lý<select required className={countInput} value={target?._id ?? ''} onChange={e => {
          setTarget(e.target.value); setCode(null); setCorrectTag(false);
        }}>
          <option value="">Chọn biên bản</option>{eligible.map(report => <option key={report._id} value={report._id}>
            {report.department} · {report.title} · {report.status} · {report._id.slice(-6)}
          </option>)}
        </select></label>
        <label>Thiết bị đối chiếu<select name="equipmentCode" className={countInput} required value={code}
          onChange={e => { setCode(e.target.value); setCorrectTag(false); }}>
          <option value="">Chọn thiết bị</option>{target?.items.filter(item => target.status !== 'Hoàn tất'
            || (item.presence === 'found' && item.countPolicy === 'individual' && item.observedLocation)).map(item => <option value={item.equipmentCode} key={item.equipmentCode}>
            {item.equipmentName} · {item.equipmentCode}{item.serial && ' · ' + item.serial}
          </option>)}
        </select></label>
        {selected && <p>Đơn vị quản lý · {selected.department}</p>}
        {requiresSerial && <label>Serial đã xác minh trên thiết bị hoặc ảnh nhãn máy<input name="verifiedSerial" {...required} maxLength={200} /></label>}
        {selected && selected.countPolicy !== 'individual' && <p>Chiếc này sẽ được tính theo mã. Nếu nhóm đã ghi số lượng, cần đếm lại các chiếc còn lại.</p>}
        {mismatchedTag && <div className="space-y-2 rounded-md border border-amber-300 p-2">
          <p>Tem đã đọc là {entry.tag}. Thiết bị đang chọn có mã {code}.</p>
          <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={correctTag}
            onChange={e => setCorrectTag(e.target.checked)} />Tôi đã kiểm tra và xác nhận tem sai trên chiếc này</label>
          {correctTag && <label>Căn cứ xác định mã đúng (serial, ảnh nhãn hoặc chứng từ)
            <input {...required} name="correctionEvidence" maxLength={1000} /></label>}
        </div>}
      </>}
      <label>Căn cứ đối chiếu<input {...required} maxLength={1000} name="reason" /></label>
      <div className="flex flex-wrap gap-2"><button type="submit" className={saveButton} disabled={outcome === 'matched' && mismatchedTag && !correctTag}>Xác nhận kết quả</button>
        <button type="button" className={countButton} onClick={() => onEdit(null)}>Hủy</button></div>
    </fieldset>
  </form>;
}

export default function InventoryFieldPanel(props: FieldProps) {
  const { audit, editable, manage, blocked, editor, onEdit } = props;
  const observations = audit.fieldObservations ?? [];
  const remaining = observations.filter(entry => entry.status === 'pending').length;
  const computers = audit.items.filter(item => item.countPolicy === 'individual');
  return <section className="space-y-2 rounded-md border p-3 text-sm" aria-label="Xác minh tại phòng">
    <h4 className="font-medium">Xác minh tại phòng</h4>
    {computers.length > 0 && <p>Tìm thấy {computers.filter(row => row.presence === 'found').length}/{computers.length} thiết bị cần kiểm theo chiếc
      {' · '}Không tìm thấy {computers.filter(row => row.presence === 'missing').length}</p>}
    {editable && !blocked && <div className="flex flex-wrap gap-2">
      {computers.length > 0 && <button type="button" className={countButton} onClick={() => onEdit({ kind: 'field' })}>Quét hoặc xác nhận từng máy</button>}
      <button type="button" className={countButton} onClick={() => onEdit({ kind: 'observe' })}>Ghi thiết bị theo tem, serial hoặc nơi thực thấy</button>
    </div>}
    {(editor?.kind === 'field' || editor?.kind === 'observe') && <FieldForm key={editor.kind} {...props} />}
    {remaining > 0 && <p role="status" className="text-amber-900">Còn {remaining} ghi nhận chờ HCTH đối chiếu trước khi chốt.</p>}
    {observations.map(row => <div key={row._id} className="space-y-1 border-t py-2">
      <p className="font-medium">{row.equipmentName} · {labels[row.status]}</p><p>Nơi thực thấy · {row.location} · {row.evidence}</p>
      {row.status === 'matched' && <p>Đơn vị quản lý · {row.targetDepartment || props.reports.find(report => report._id === row.targetReport)?.department || 'Xem biên bản đã ghép'}
        {row.targetReport !== audit._id && ' · Đã tính ở biên bản quản lý; khi nhập tổng tại phòng này, bỏ chiếc đã ghép.'}</p>}
      {(row.serial || row.verifiedSerial) && <p>Serial · {row.serial || row.verifiedSerial}</p>}
      {row.tag && <p>Tem đã đọc · {row.tag}</p>}
      {row.tagCorrection && <p>Đính chính tem · {row.tagCorrection.observedTag} → {row.tagCorrection.verifiedCode} · {row.tagCorrection.evidence} · {row.tagCorrection.verifiedBy}</p>}
      <AttachmentLink path={row.photo} label="Xem ảnh tại phòng" />
      <p>{row.checkedByName || row.checkedBy} · {new Date(row.checkedAt).toLocaleString('vi-VN')}</p>
      {row.resolutionNote && <p>Kết luận của {row.resolvedBy} · {row.resolutionNote}{row.targetCode && ' · ' + row.targetCode}</p>}
      {manage && !blocked && row.status === 'pending' && <button type="button" className={countButton}
        onClick={() => onEdit({ kind: 'resolve', entry: row })}>Đối chiếu ghi nhận</button>}
      {editor?.kind === 'resolve' && editor.entry._id === row._id && <ResolutionForm {...props} entry={row} />}
    </div>)}
  </section>;
}
