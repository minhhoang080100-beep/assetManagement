import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import api, { ApiError } from '../lib/api';
import { assessmentFields, equipmentTypeCode, isAssessmentField } from '../lib/equipmentProfile';
import { canSubmitEquipmentInfo, SUPPLEMENTS_PATH, supplementFieldsQueryKey, supplementQueryKey, type EquipmentSubmission, type SupplementFields } from '../lib/equipmentSubmissions';
import { getErrorMessage } from '../lib/errors';
import { formatVietnamDateInput } from '../lib/storedDate';
import type { AuthUser, Equipment, UploadResponse } from '../lib/types';
import AttachmentLink from './AttachmentLink';
import AssessmentFieldInput from './AssessmentFieldInput';

const inputClass = 'mt-1 min-h-11 w-full min-w-0 rounded-md border bg-background px-3 py-2 text-base sm:text-sm';
const buttonClass = 'inline-flex min-h-11 items-center justify-center rounded-md border px-3 text-sm font-medium disabled:opacity-50';
const imageTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const maxPhotos = 12;

function readPendingRequest(key: string) {
  try { return sessionStorage.getItem(key) ?? ''; } catch { return ''; }
}

function rememberRequest(key: string, id: string, acknowledged = false) {
  try {
    if (!acknowledged) sessionStorage.setItem(key, id);
    else if (readPendingRequest(key) === id) sessionStorage.removeItem(key);
  } catch { /* A restricted browser still reuses the in-memory request ID. */ }
}

type Props = {
  user: AuthUser;
  assessmentOnly?: boolean;
  asset?: Equipment;
  submission?: EquipmentSubmission;
  onDone: () => void;
  onCancel: () => void;
};

export default function EquipmentSubmissionForm({ user, asset, submission, assessmentOnly, onDone, onCancel }: Props) {
  const template = useQuery({
    queryKey: supplementFieldsQueryKey, queryFn: () => api.get<SupplementFields>(SUPPLEMENTS_PATH + '/fields'),
  });
  const linkedAsset = useQuery({
    queryKey: ['equipments', submission?.equipmentCode],
    queryFn: () => api.get<Equipment>('/api/equipments/' + encodeURIComponent(submission!.equipmentCode!)),
    enabled: Boolean(submission?.equipmentId && submission.equipmentCode && !asset),
  });
  const equipment = asset ?? (submission?.equipmentId ? linkedAsset.data : undefined);
  const needsAsset = Boolean(submission?.equipmentId && submission.equipmentCode && !asset);
  if (template.isError || (needsAsset && linkedAsset.isError)) {
    return <section className="space-y-3 rounded-xl border p-4 text-sm" role="alert">
      <p>{getErrorMessage(template.error || linkedAsset.error, 'Không thể tải biểu mẫu hoặc hồ sơ thiết bị.')}</p>
      <div className="flex gap-2">
        <button type="button" className={buttonClass} onClick={() => {
          if (template.isError) void template.refetch();
          if (needsAsset && linkedAsset.isError) void linkedAsset.refetch();
        }}>Thử lại</button>
        <button type="button" className={buttonClass} onClick={onCancel}>Đóng</button>
      </div>
    </section>;
  }
  if (!template.data || (needsAsset && linkedAsset.isLoading)) return <p role="status" className="p-4 text-sm">Đang tải biểu mẫu bổ sung…</p>;
  if (!canSubmitEquipmentInfo(user, equipment) || (submission && (submission.status !== 'NEEDS_INFO'
    || submission.submittedBy !== user.username || submission.submittedDepartment !== user.department
    || (submission.equipmentId && (equipment?._id !== submission.equipmentId || equipment?.department !== submission.department))))) {
    return <section role="alert" className="space-y-3 rounded-xl border p-4 text-sm">
      <p>Tài khoản hiện tại không thể gửi bổ sung cho hồ sơ này.</p>
      <button className={buttonClass} onClick={onCancel} type="button">Đóng</button>
    </section>;
  }
  return <SubmissionEditor key={submission?._id ?? equipment?._id ?? 'unknown'} user={user} asset={equipment}
    submission={submission} template={template.data} assessmentOnly={assessmentOnly} onDone={onDone} onCancel={onCancel} />;
}

function PhotoThumbnail({ file }: { file: File }) {
  const ref = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const preview = URL.createObjectURL(file);
    if (ref.current) ref.current.src = preview;
    return () => URL.revokeObjectURL(preview);
  }, [file]);
  return <img ref={ref} alt="" className="h-14 w-14 shrink-0 rounded-md border object-cover" />;
}

function SubmissionEditor({ user, asset, submission, template, assessmentOnly, onDone, onCancel }: Props & { template: SupplementFields }) {
  const client = useQueryClient();
  const groupId = useId();
  const today = formatVietnamDateInput();
  const [observedOn, setObservedOn] = useState(submission?.observedOn ?? today);
  const [source, setSource] = useState(submission?.source ?? 'Quan sát trực tiếp');
  const [reporter, setReporter] = useState('');
  const [name, setName] = useState(submission?.equipmentName ?? '');
  const [expectedRevision] = useState(submission?.revision);
  const [values, setValues] = useState<Record<string, string>>(submission?.values ?? {});
  const [photos, setPhotos] = useState<string[]>(submission?.photos ?? []);
  const [files, setFiles] = useState<File[]>([]);
  const uploaded = useRef(new Map<File, string>());
  const receiptKey = JSON.stringify(['equipment-supplement-receipt', user.username, user.department, asset?._id ?? 'unknown']);
  const [receiptId, setReceiptId] = useState(() => !submission ? readPendingRequest(receiptKey) : '');
  const requestId = useRef(receiptId);
  const receipt = useQuery({
    queryKey: [...supplementQueryKey, 'receipt', receiptId], enabled: Boolean(receiptId), retry: false,
    queryFn: () => api.get<Array<{ _id: string }>>(SUPPLEMENTS_PATH + '?requestId=' + encodeURIComponent(receiptId) + '&summary=1'),
  });
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [error, setError] = useState('');
  const alertRef = useRef<HTMLParagraphElement>(null);
  const typeFields = asset ? template.fieldsByType[equipmentTypeCode(asset)] ?? {} : {};
  const allowed = { ...template.commonFields, ...typeFields };
  const obsolete = Object.entries(values).filter(([key, value]) => value.trim() && !Object.hasOwn(allowed, key));

  function showError(message: string) {
    setError(message);
    requestAnimationFrame(() => alertRef.current?.focus());
  }

  function chooseFiles(event: ChangeEvent<HTMLInputElement>) {
    const selected = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';
    if (!selected.length) return;
    if (photos.length + files.length + selected.length > maxPhotos) return showError('Mỗi phiếu được đính kèm tối đa 12 ảnh.');
    if (selected.some(file => !imageTypes.includes(file.type) || file.size > 5 * 1024 * 1024 || !file.size)) {
      return showError('Chọn ảnh JPG, PNG, WebP hoặc GIF có dung lượng từ 1 byte đến 5 MB.');
    }
    setFiles(previous => [...previous, ...selected]);
    setError('');
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current) return;
    if (submission && submission.revision !== expectedRevision) return showError('Phiếu đã thay đổi. Đóng biểu mẫu rồi mở lại để xem lần cập nhật mới.');
    if (obsolete.length) return showError('Kiểm tra các thông số của loại thiết bị cũ trước khi gửi phiếu.');
    const entries = Object.fromEntries(Object.entries(values)
      .filter(([key, value]) => Object.hasOwn(allowed, key) && value.trim())
      .map(([key, value]) => [key, value.trim()]));
    if (!asset && (!name.trim() || !entries.observedLocation)) return showError('Nhập tên nhận biết và vị trí quan sát để HCTH đối chiếu thiết bị.');
    if (!Object.keys(entries).length && !photos.length && !files.length) return showError('Điền ít nhất một thông tin quan sát được hoặc chọn một ảnh.');
    if (!source.trim() || (!user.isNamedAccount && !reporter.trim())) return showError('Ghi rõ nguồn thông tin và họ tên người cung cấp.');
    setError('');
    setBusy(true);
    sending.current = true;
    let attemptedCreate = false;
    try {
      if (!submission && !requestId.current) requestId.current = crypto.randomUUID();
      const paths = [...photos];
      for (const file of files) {
        let path = uploaded.current.get(file);
        if (!path) {
          const data = new FormData();
          data.append('file', file);
          path = (await api.upload<UploadResponse>('/api/upload', data)).url;
          uploaded.current.set(file, path);
        }
        paths.push(path);
      }
      const body = { observedOn, source: source.trim(), values: entries, photos: paths,
        ...(!user.isNamedAccount && { reporterName: reporter.trim() }), ...(!asset && { equipmentName: name.trim() }) };
      if (submission) {
        await api.post(SUPPLEMENTS_PATH + '/' + submission._id + '/resubmit', { ...body, expectedRevision });
      } else {
        rememberRequest(receiptKey, requestId.current);
        attemptedCreate = true;
        await api.post(SUPPLEMENTS_PATH, { ...body, requestId: requestId.current, ...(asset && { equipmentId: asset._id }) });
        rememberRequest(receiptKey, requestId.current, true);
      }
      void client.invalidateQueries({ queryKey: supplementQueryKey });
      toast.success(assessmentOnly ? 'Đã gửi đánh giá của phòng cho HCTH.' : 'Đã gửi thông tin để HCTH đối chiếu.');
      onDone();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 409) void client.invalidateQueries({ queryKey: supplementQueryKey });
      if (attemptedCreate && (!(failure instanceof ApiError) || failure.status >= 500 || failure.status === 409)) {
        setReceiptId(requestId.current);
        if (receiptId) void receipt.refetch();
      } else if (attemptedCreate) {
        rememberRequest(receiptKey, requestId.current, true);
      }
      showError(getErrorMessage(failure, 'Chưa gửi được phiếu. Bạn có thể thử lại.'));
    } finally {
      setBusy(false);
      sending.current = false;
    }
  }

  function field(key: string) {
    if (!Object.hasOwn(allowed, key)) return null;
    const current = asset && (key === 'specs' || key === 'accessories' ? asset[key] : asset.assetProfile?.values?.[key]);
    const required = !asset && key === 'observedLocation';
    const inputProps = { className: inputClass, maxLength: 600, required, value: values[key] ?? '',
      onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
        setValues(previous => ({ ...previous, [key]: event.target.value })) };
    return <label key={key} className="block min-w-0 text-sm">
      <span className="font-medium">{allowed[key]}{required ? ' *' : ''}</span>
      {isAssessmentField(key)
        ? <AssessmentFieldInput field={key} className={inputClass} options={template.fieldOptions?.[key]}
          value={values[key] ?? ''} onChange={value => setValues(previous => ({ ...previous, [key]: value }))} />
        : key === 'specs'
        ? <textarea {...inputProps} rows={2} />
        : <input {...inputProps} type={key === 'lastService' ? 'date' : 'text'}
          {...(['ports', 'pageCount'].includes(key) && { inputMode: 'numeric' as const, pattern: '[0-9]+' })}
          placeholder={key === 'observedLocation' ? 'Ví dụ: Cửa Lò, tầng 2, phòng giao ban' : undefined} />}
      {current && <span className="mt-1 block break-words text-xs text-muted-foreground">Hồ sơ hiện ghi · {current}</span>}
    </label>;
  }

  if (receiptId && (receipt.isError || !receipt.data || receipt.data.length > 0)) {
    const found = Boolean(receipt.data?.length);
    return <section className="space-y-3 rounded-xl border bg-card p-4 text-sm">
      <p role={receipt.isError ? 'alert' : 'status'}>{found ? 'HCTH đã nhận được phiếu của lần gửi trước.'
        : receipt.isError ? 'Chưa kiểm tra được kết quả của lần gửi trước.' : 'Đang kiểm tra kết quả của lần gửi trước…'}</p>
      <div className="flex flex-wrap gap-2">
        {receipt.isError && <button type="button" className={buttonClass} disabled={receipt.isFetching} onClick={() => void receipt.refetch()}>Kiểm tra lại</button>}
        <button type="button" className={buttonClass} onClick={() => {
          if (!found) return onCancel();
          rememberRequest(receiptKey, receiptId, true);
          void client.invalidateQueries({ queryKey: supplementQueryKey });
          onDone();
        }}>Đóng</button>
      </div>
    </section>;
  }

  return <form onSubmit={save} aria-labelledby={groupId} className="min-w-0 space-y-5 rounded-xl border bg-card p-4 sm:p-6">
    <div>
      <h2 id={groupId} className="text-lg font-semibold">{submission ? 'Bổ sung theo yêu cầu của HCTH'
        : assessmentOnly ? 'Gửi đánh giá của phòng cho HCTH' : asset ? 'Bổ sung thông tin thiết bị' : 'Ghi nhận thiết bị chưa xác định'}</h2>
      <p className="mt-1 break-words text-sm text-muted-foreground">{asset ? [asset.name, asset.code, asset.department].join(' · ') : user.department}</p>
      {submission?.reviewNote && <p className="mt-3 rounded-md bg-amber-50 p-3 text-sm text-amber-950">HCTH yêu cầu · {submission.reviewNote}</p>}
    </div>
    <fieldset disabled={busy} className="min-w-0 space-y-5">
      {!asset && <label className="block text-sm font-medium">Tên hoặc mô tả nhận biết thiết bị *
        <input className={inputClass} required maxLength={200} value={name} onChange={e => setName(e.target.value)} placeholder="Ví dụ: Máy in Canon màu xám, chưa dán tem" />
      </label>}
      <div className="grid gap-4 sm:grid-cols-2">
        {field('observedLocation')}
        {assessmentFields.map(field)}
      </div>
      <fieldset className="min-w-0 space-y-2">
        <legend className="font-semibold">Ảnh thiết bị</legend>
        <p className="text-sm text-muted-foreground">Có thể chụp toàn cảnh, tem máy hoặc vị trí hỏng. Tối đa 12 ảnh, mỗi ảnh 5 MB.</p>
        <div className="flex flex-wrap gap-2">
          <label className={buttonClass + ' relative cursor-pointer focus-within:ring-2 focus-within:ring-primary'}>Chụp ảnh
            <input className="sr-only" type="file" accept={imageTypes.join(',')} capture="environment" onChange={chooseFiles} />
          </label>
          <label className={buttonClass + ' relative cursor-pointer focus-within:ring-2 focus-within:ring-primary'}>Chọn ảnh có sẵn
            <input className="sr-only" type="file" multiple accept={imageTypes.join(',')} onChange={chooseFiles} />
          </label>
        </div>
        {(photos.length > 0 || files.length > 0) && <ul className="divide-y rounded-md border px-3 text-sm">
          {photos.map((path, i) => <li key={path} className="flex items-center justify-between gap-2">
            <AttachmentLink path={path} label={'Ảnh đã gửi ' + (i + 1)} />
            <button type="button" className={buttonClass} aria-label={'Bỏ ảnh đã gửi ' + (i + 1)} onClick={() => setPhotos(photos.filter(item => item !== path))}>Bỏ</button>
          </li>)}
          {files.map((file, i) => <li key={i} className="flex items-center gap-2 py-1">
            <PhotoThumbnail file={file} /><span className="min-w-0 flex-1 break-all">{file.name}</span>
            <button className={buttonClass} type="button" aria-label={'Bỏ ảnh ' + file.name} onClick={() => setFiles(files.filter((_, index) => index !== i))}>Bỏ</button>
          </li>)}
        </ul>}
      </fieldset>
      {!assessmentOnly && <fieldset className="min-w-0 space-y-3">
        <legend className="mb-1 font-semibold">Đặc điểm và thông số</legend>
        <p className="text-sm text-muted-foreground">Điền những thông tin bạn xác định được tại thiết bị.</p>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Object.keys(allowed).filter(key => key !== 'observedLocation' && !isAssessmentField(key)).map(field)}
        </div>
        {obsolete.length > 0 && <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
          <p>Loại thiết bị hiện tại đã thay đổi. Kiểm tra rồi bỏ những thông số dưới đây khỏi lần gửi này.</p>
          {obsolete.map(([key, value]) => <div key={key} className="flex flex-wrap items-center justify-between gap-2">
            <p className="break-words">{Object.values(template.fieldsByType).find(fields => fields[key])?.[key] ?? key} · {value}</p>
            <button type="button" className={buttonClass} onClick={() => setValues(previous => ({ ...previous, [key]: '' }))}>Bỏ thông số</button>
          </div>)}
        </div>}
      </fieldset>}
      <fieldset className="min-w-0">
        <legend className="mb-3 font-semibold">Nguồn ghi nhận</legend>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <label className="min-w-0 text-sm font-medium">Ngày quan sát *
            <input className={inputClass} type="date" required max={today} value={observedOn} onChange={e => setObservedOn(e.target.value)} />
          </label>
          <label className="text-sm font-medium">Nguồn thông tin *
            <input className={inputClass} required maxLength={300} value={source} onChange={e => setSource(e.target.value)} />
          </label>
          {user.isNamedAccount ? <p className="text-sm font-medium">Người cung cấp thông tin<span className="mt-2 block font-normal">{user.fullName}</span></p>
            : <label className="text-sm font-medium">Họ tên người cung cấp *
              <input className={inputClass} required autoComplete="name" maxLength={150} value={reporter} onChange={e => setReporter(e.target.value)}
                placeholder={submission ? 'Nhập họ tên người đã gửi phiếu' : 'Nhập họ tên của bạn'} />
            </label>}
        </div>
      </fieldset>
    </fieldset>
    {error && <p role="alert" tabIndex={-1} ref={alertRef} className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900">{error}</p>}
    <div className="flex flex-wrap gap-2">
      <button type="submit" disabled={busy} className={buttonClass + ' bg-primary text-primary-foreground'}>{busy ? 'Đang gửi…' : assessmentOnly ? 'Gửi đánh giá cho HCTH' : 'Gửi HCTH đối chiếu'}</button>
      <button type="button" disabled={busy} onClick={onCancel} className={buttonClass}>Hủy</button>
    </div>
  </form>;
}
