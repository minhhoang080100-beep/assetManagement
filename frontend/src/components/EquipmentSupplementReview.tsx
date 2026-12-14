import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import api, { ApiError } from '../lib/api';
import { getErrorMessage } from '../lib/errors';
import { assetMatchesText } from '../lib/equipmentDirectory';
import { equipmentTypeCode } from '../lib/equipmentProfile';
import { SUPPLEMENTS_PATH, supplementQueryKey, type EquipmentSubmission, type SupplementFields } from '../lib/equipmentSubmissions';
import type { Equipment } from '../lib/types';
import AttachmentLink from './AttachmentLink';

const input = 'mt-1 min-h-11 w-full rounded-md border bg-background px-3 py-2 text-sm';
const button = 'min-h-11 rounded-md border px-4 text-sm font-medium hover:bg-accent disabled:opacity-50';
type Props = { submission: EquipmentSubmission; assets: Equipment[]; fields: SupplementFields };

function currentValue(asset: Equipment | undefined, key: string): string {
  if (!asset) return '';
  if (key === 'specs' || key === 'accessories') return asset[key] ?? '';
  return asset.assetProfile?.values?.[key] ?? '';
}

function ReviewDecision({ submission, target, fields }: {
  submission: EquipmentSubmission; target?: Equipment; fields: SupplementFields;
}) {
  const pending = submission.status === 'PENDING';
  const canProcess = pending && (!submission.equipmentId || Boolean(target));
  const [action, setAction] = useState<'accept' | 'clarify' | 'dismiss'>(canProcess ? 'accept' : 'dismiss');
  const [selected, setSelected] = useState<string[]>([]);
  const [photos, setPhotos] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const client = useQueryClient();
  const refresh = () => Promise.all([
    client.invalidateQueries({ queryKey: supplementQueryKey }), client.invalidateQueries({ queryKey: ['equipments'] }),
    client.invalidateQueries({ queryKey: ['inventory-condition-drafts', 2026] }),
  ]);
  const mutation = useMutation({
    mutationFn: () => api.post(`${SUPPLEMENTS_PATH}/${submission._id}/review`, {
      expectedRevision: submission.revision, action, ...(note.trim() && { note: note.trim() }),
      ...(action === 'accept' && target && {
        acceptedFields: selected, acceptedPhotos: photos, expectedProfileRevision: target.assetProfile?.revision ?? 0,
        ...(!submission.equipmentId && { equipmentId: target._id, expectedDepartment: target.department ?? '' }),
      }),
    }),
    onSuccess: async () => {
      toast.success(action === 'accept' ? 'Đã cập nhật các mục được xác nhận.' :
        action === 'clarify' ? 'Đã gửi yêu cầu bổ sung.' : 'Đã kết thúc phiếu.');
      await refresh();
    },
  });
  const values = Object.entries(submission.values);
  const evidence = submission.photos;
  const currentPhotos = [...new Set([...(target?.assetProfile?.photos ?? []), ...(target?.images ?? [])])];
  const partial = selected.length < values.length || photos.length < evidence.length;
  const needNote = action !== 'accept' || partial;
  const allowed = { ...fields.commonFields, ...fields.fieldsByType[target ? equipmentTypeCode(target) : 'TB'] };
  const allLabels = Object.assign({}, ...Object.values(fields.fieldsByType), fields.commonFields) as Record<string, string>;
  const conflict = mutation.error instanceof ApiError && mutation.error.status === 409;

  function submit(event: FormEvent) {
    event.preventDefault();
    if ((needNote && !note.trim()) || (action === 'accept' && (!target || !selected.length && !photos.length))) return;
    mutation.mutate();
  }
  return <form className="space-y-4" onSubmit={submit}>
    <fieldset disabled={mutation.isPending || refreshing} className="min-w-0 space-y-4">
      <label className="block text-sm font-medium">Cách xử lý
        <select className={input} value={action} onChange={event => setAction(event.target.value as typeof action)}>
          {canProcess && <option value="accept">Xác nhận và cập nhật hồ sơ</option>}
          {canProcess && <option value="clarify">Yêu cầu người gửi bổ sung</option>}
          <option value="dismiss">Kết thúc phiếu, không cập nhật hồ sơ</option>
        </select>
      </label>
      {action === 'accept' && !target && <p className="text-sm text-amber-800">Cần xác định đúng thiết bị trước khi cập nhật hồ sơ.</p>}
      {values.length > 0 && <ul className="divide-y rounded-md border">{values.map(([key, value]) => {
        const label = allowed[key] ?? allLabels[key] ?? key;
        const canSelect = action === 'accept' && target && Object.hasOwn(allowed, key);
        return <li className="space-y-1 p-3 text-sm" key={key}>
          <p className="font-medium">{label}</p>
          {target && <p className="break-words text-muted-foreground">Đang lưu · {currentValue(target, key) || 'Chưa ghi'}</p>}
          <p className="whitespace-pre-wrap break-words">Nhân viên gửi · {value}</p>
          {canSelect && <label className="inline-flex min-h-11 items-center gap-2">
            <input type="checkbox" checked={selected.includes(key)}
              onChange={e => setSelected(e.target.checked ? [...selected, key] : selected.filter(item => item !== key))} />
            Xác nhận {label.toLocaleLowerCase('vi')}
          </label>}
          {action === 'accept' && target && !canSelect && <p>Trường này không áp dụng cho loại thiết bị đã chọn.</p>}
        </li>;
      })}</ul>}
      {evidence.length > 0 && <fieldset className="min-w-0 rounded-md border p-3 text-sm">
        <legend className="px-1 font-medium">Ảnh nhân viên gửi</legend>
        {currentPhotos.length > 0 && <details className="mb-2">
          <summary className="cursor-pointer py-2 font-medium">Xem {currentPhotos.length} ảnh đang lưu trong hồ sơ</summary>
          {currentPhotos.map((path, index) => <AttachmentLink key={path} path={path} label={'Ảnh hồ sơ ' + (index + 1)} />)}
        </details>}
        {evidence.map((path, index) => <div key={path} className="flex flex-wrap items-center gap-x-4">
          <AttachmentLink path={path} label={`Mở ảnh ${index + 1}`} />
          {action === 'accept' && target && <label className="inline-flex min-h-11 items-center gap-2">
            <input type="checkbox" checked={photos.includes(path)}
              onChange={e => setPhotos(e.target.checked ? [...photos, path] : photos.filter(p => p !== path))} />
            Đưa ảnh {index + 1} vào hồ sơ
          </label>}
        </div>)}
      </fieldset>}
      {action === 'accept' && target && <p className="text-sm text-muted-foreground">Mục được chọn sẽ được ghi vào hồ sơ. Các mục còn lại lưu trong phiếu này để tra cứu.</p>}
      <label className="block text-sm font-medium">{action === 'clarify' ? 'Thông tin cần bổ sung' : action === 'dismiss' ? 'Lý do kết thúc phiếu' : partial ? 'Lý do bỏ qua các mục còn lại' : 'Ghi chú đối chiếu (nếu có)'}
        <textarea className={input} rows={2} maxLength={1000} required={needNote} value={note} onChange={e => setNote(e.target.value)} />
      </label>
      {mutation.isError && <div role="alert" className="space-y-2 text-sm text-destructive">
        <p>{getErrorMessage(mutation.error, 'Chưa lưu được kết quả đối chiếu.')}</p>
        {conflict && <button type="button" className={button} onClick={async () => {
          setRefreshing(true);
          try { await refresh(); setSelected([]); setPhotos([]); mutation.reset(); } finally { setRefreshing(false); }
        }}>Tải lại hồ sơ để đối chiếu</button>}
      </div>}
      <button type="submit" className="min-h-11 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-50"
        disabled={mutation.isPending || refreshing || conflict || (needNote && !note.trim()) || (action === 'accept' && (!target || !selected.length && !photos.length))}>
        {mutation.isPending ? 'Đang lưu…' : action === 'clarify' ? 'Gửi yêu cầu bổ sung' : action === 'dismiss' ? 'Kết thúc phiếu' : 'Xác nhận các mục đã chọn'}
      </button>
    </fieldset>
  </form>;
}

export default function EquipmentSupplementReview({ submission, assets, fields }: Props) {
  const [term, setTerm] = useState('');
  const [selected, setSelected] = useState('');
  const active = assets.filter(asset => asset._id && !asset.archivedAt && asset.status !== 'Thanh lý'
    && (!submission.equipmentId || asset.department === submission.department));
  const target = active.find(asset => asset._id === (submission.equipmentId || selected));
  const matches = !submission.equipmentId && term.trim() ? active.filter(asset => assetMatchesText(asset, term)) : [];
  return <div className="space-y-4 border-t pt-4">
    {submission.equipmentId && !target && <p className="rounded-md bg-amber-50 p-3 text-sm text-amber-950">
      Thiết bị đã ghi trong phiếu hiện không còn trong danh mục đang sử dụng của đơn vị này. HCTH có thể kết thúc phiếu và ghi rõ lý do.
    </p>}
    {submission.status === 'PENDING' && !submission.equipmentId && <fieldset className="min-w-0 space-y-2">
      <legend className="font-semibold">Ghép ghi nhận với thiết bị</legend>
      <label className="block text-sm">Tìm theo tên, mã hoặc đơn vị quản lý
        <input type="search" className={input} value={term} onChange={e => { setTerm(e.target.value); setSelected(''); }} />
      </label>
      {matches.length > 0 && <label className="block text-sm">Chọn đúng chiếc đã đối chiếu
        <select className={input} value={selected} onChange={e => setSelected(e.target.value)}>
          <option value="">Chọn thiết bị</option>
          {matches.map(asset => <option key={asset.code} value={asset._id}>{asset.name} · {asset.code} · {asset.department}</option>)}
        </select>
      </label>}
      {term.trim() && !matches.length && <p className="text-sm">Chưa tìm thấy thiết bị khớp.</p>}
    </fieldset>}
    {target && <div className="rounded-md bg-muted p-3 text-sm">
      <Link className="font-medium text-primary underline" to={'/equipment/' + encodeURIComponent(target.code)}>{target.name} · {target.code}</Link>
      <p>Đơn vị quản lý trên sổ · {target.department || 'Chưa ghi đơn vị'}</p>
    </div>}
    <ReviewDecision key={`${submission.revision}/${target?._id ?? ''}/${target?.assetProfile?.revision ?? 0}/${target?.updatedAt ?? ''}`}
      submission={submission} target={target} fields={fields} />
  </div>;
}
