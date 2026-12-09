import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import api from '../lib/api';
import { getErrorMessage } from '../lib/errors';
import { equipmentTypeCode } from '../lib/equipmentProfile';
import type { AuthUser, Equipment } from '../lib/types';
import { canSubmitEquipmentInfo, SUPPLEMENTS_PATH, supplementQueryKey, type EquipmentSubmission, type SupplementFields, type SupplementStatus } from '../lib/equipmentSubmissions';
import { formatStoredDate } from '../lib/storedDate';
import EquipmentSupplementReview from './EquipmentSupplementReview';
import AttachmentLink from './AttachmentLink';
import QueryErrorState from './QueryErrorState';

const statuses: Record<SupplementStatus, string> = {
  PENDING: 'Chờ HCTH đối chiếu', NEEDS_INFO: 'Cần người gửi bổ sung', ACCEPTED: 'Đã cập nhật hồ sơ', DISMISSED: 'Đã kết thúc phiếu',
};
const control = 'mt-1 min-h-11 w-full rounded-md border bg-background px-3 py-2 text-sm';
export type EquipmentSubmissionSummary = Pick<EquipmentSubmission, '_id' | 'equipmentId' | 'equipmentCode' | 'equipmentName'
  | 'department' | 'submittedBy' | 'submittedByName' | 'observedOn' | 'status' | 'revision' | 'resolvedEquipmentId'>;
type Props = {
  user: AuthUser; assets: Equipment[]; submissions: EquipmentSubmissionSummary[]; fields: SupplementFields;
  onResubmit: (item: EquipmentSubmission) => void; assetId: string;
};

function Evidence({ item, fields, asset, acceptedFields, acceptedPhotos }: {
  item: Pick<EquipmentSubmission, 'values' | 'photos'>; fields: SupplementFields;
  asset?: Equipment; acceptedFields?: string[]; acceptedPhotos?: string[];
}) {
  const labels = Object.assign({}, ...Object.values(fields.fieldsByType), fields.commonFields,
    asset ? fields.fieldsByType[equipmentTypeCode(asset)] : {}) as Record<string, string>;
  return <div className="divide-y rounded-md border text-sm">
    {Object.entries(item.values).map(([key, value]) => <div key={key} className="space-y-1 px-3 py-2">
      <p className="font-medium">{labels[key] ?? key}</p>
      <p className="whitespace-pre-wrap break-words">{value}</p>
      {acceptedFields && <p className="text-muted-foreground">{acceptedFields.includes(key) ? 'Đã đưa vào hồ sơ' : 'Chưa đưa vào hồ sơ'}</p>}
    </div>)}
    {item.photos.map((photo, index) => <div key={photo} className="flex flex-wrap items-center gap-2 px-2">
      <AttachmentLink path={photo} label={'Mở ảnh ' + (index + 1)} />
      {acceptedPhotos && <span className="text-muted-foreground">{acceptedPhotos.includes(photo) ? 'Đã đưa vào hồ sơ' : 'Chưa đưa vào hồ sơ'}</span>}
    </div>)}
  </div>;
}

export default function EquipmentSubmissionWorklist({ user, assets, submissions, fields, onResubmit, assetId }: Props) {
  const hcth = user.role === 'HCTH';
  const [status, setStatus] = useState(hcth && !assetId ? 'PENDING' : '');
  const [search, setSearch] = useState('');
  const [shown, setShown] = useState(20);
  const [expanded, setExpanded] = useState('');
  const detail = useQuery({
    queryKey: [...supplementQueryKey, 'detail', user.username, user.department, user.role, expanded],
    enabled: Boolean(expanded),
    queryFn: () => api.get<EquipmentSubmission>(SUPPLEMENTS_PATH + '/' + encodeURIComponent(expanded)),
  });
  const normalized = search.trim().toLocaleLowerCase('vi');
  const visible = submissions.filter(item => (!status || item.status === status)
    && (!assetId || item.equipmentId === assetId || (hcth && item.resolvedEquipmentId === assetId))
    && [item.equipmentName, item.equipmentCode, item.submittedBy, item.submittedByName, item.department]
      .some(value => value?.toLocaleLowerCase('vi').includes(normalized)));
  return <section className="space-y-3" aria-label="Danh sách phiếu bổ sung">
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="text-sm font-medium">Tìm phiếu bổ sung
        <input type="search" className={control} value={search} placeholder="Tên thiết bị, mã hoặc người gửi" onChange={e => { setSearch(e.target.value); setShown(20); }} />
      </label>
      <label className="text-sm font-medium">Trạng thái phiếu
        <select className={control} value={status} onChange={e => { setStatus(e.target.value); setShown(20); }}>
          <option value="">Tất cả trạng thái</option>
          {Object.entries(statuses).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
        </select>
      </label>
    </div>
    <p role="status" className="text-sm text-muted-foreground">{visible.length ? visible.length + ' phiếu' : 'Chưa có phiếu phù hợp.'}</p>
    {visible.slice(0, shown).map(summary => {
      const open = summary._id === expanded;
      const item = open ? detail.data : undefined;
      const known = item?.equipmentId ? assets.find(asset => asset._id === item.equipmentId) : undefined;
      const resolved = hcth && item?.resolvedEquipmentId && !known ? assets.find(asset => asset._id === item.resolvedEquipmentId) : undefined;
      return <article key={summary._id} className="rounded-lg border bg-card">
        <button type="button" aria-expanded={open} onClick={() => setExpanded(open ? '' : summary._id)}
          className="flex min-h-11 w-full flex-wrap items-center justify-between gap-2 p-3 text-left hover:bg-accent">
          <span><strong className="block">{summary.equipmentName}</strong><span className="text-sm text-muted-foreground">{summary.department} · {formatStoredDate(summary.observedOn)}</span></span>
          <span className="rounded-md bg-muted px-2 py-1 text-sm font-medium">{statuses[summary.status]}</span>
        </button>
        {open && detail.isError && <QueryErrorState message={getErrorMessage(detail.error, 'Chưa tải được phiếu.')} onRetry={() => { void detail.refetch(); }} isRetrying={detail.isFetching} />}
        {open && !detail.isError && !item && <p className="p-3 text-sm" role="status">Đang tải chi tiết phiếu…</p>}
        {open && !detail.isError && item && <div className="space-y-4 border-t p-3 sm:p-4">
          <dl className="grid gap-x-5 gap-y-2 text-sm sm:grid-cols-2">
            <div><dt className="text-muted-foreground">Người cung cấp thông tin</dt><dd>{item.submittedByName} ({item.submittedBy}) · {item.submittedDepartment}</dd></div>
            <div><dt className="text-muted-foreground">Nguồn thông tin</dt><dd className="whitespace-pre-wrap break-words">{item.source}</dd></div>
            <div><dt className="text-muted-foreground">Đơn vị của phiếu</dt><dd>{item.department}</dd></div>
            <div><dt className="text-muted-foreground">Ngày quan sát</dt><dd>{formatStoredDate(item.observedOn)}</dd></div>
            <div><dt className="text-muted-foreground">Thiết bị lúc gửi</dt><dd>{known ?
              <Link className="text-primary underline" to={'/equipment/' + encodeURIComponent(known.code)}>{known.code} · {known.name}</Link>
              : item.equipmentId ? (item.equipmentCode || 'Đã xác định lúc gửi') : 'Chưa xác định'}</dd></div>
            {resolved && <div><dt className="text-muted-foreground">HCTH đã ghép với</dt><dd>
              <Link className="text-primary underline" to={'/equipment/' + encodeURIComponent(resolved.code)}>{resolved.name} · {resolved.code}</Link> · {resolved.department}
            </dd></div>}
          </dl>
          {item.reviewNote && <div className="rounded-md bg-muted p-3 text-sm">
            <strong>Ý kiến HCTH</strong><p className="whitespace-pre-wrap break-words">{item.reviewNote}</p>
          </div>}
          {item.reviewedBy && <p className="text-sm text-muted-foreground">Người đối chiếu · {item.reviewedBy}{item.reviewedAt && ' · ' + formatStoredDate(item.reviewedAt)}</p>}
          {hcth && (item.status === 'PENDING' || item.status === 'NEEDS_INFO') ? <EquipmentSupplementReview submission={item} assets={assets} fields={fields} /> :
            <Evidence item={item} fields={fields} asset={known || resolved} acceptedFields={item.status === 'ACCEPTED' ? (item.acceptedFields ?? []) : undefined}
              acceptedPhotos={item.status === 'ACCEPTED' ? (item.acceptedPhotos ?? []) : undefined} />}
          {item.status === 'NEEDS_INFO' && item.submittedBy === user.username && item.submittedDepartment === user.department
            && (!item.equipmentId || (known && known.department === item.department && canSubmitEquipmentInfo(user, known))) && <button type="button"
            className="min-h-11 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground"
            onClick={() => onResubmit(item)}>Bổ sung theo yêu cầu</button>}
          {Boolean(item.history?.length) && <details className="rounded-md border p-3 text-sm">
            <summary className="cursor-pointer py-2 font-medium">Các lần gửi và đối chiếu trước</summary>
            <ol className="space-y-3">{item.history?.map(snapshot => <li key={snapshot.revision} className="space-y-2 border-t pt-3">
              <p className="font-medium">{statuses[snapshot.status]} · {formatStoredDate(snapshot.recordedAt ?? snapshot.observedOn)}</p>
              <p>Người ghi nhận · {snapshot.submittedByName} ({snapshot.submittedBy}) · {formatStoredDate(snapshot.observedOn)}</p>
              <p className="break-words">Nguồn · {snapshot.source}</p>
              <Evidence item={snapshot} fields={fields} asset={known || resolved} />
              {snapshot.reviewNote && <p className="break-words">Ý kiến HCTH · {snapshot.reviewNote}</p>}
            </li>)}</ol>
          </details>}
        </div>}
      </article>;
    })}
    {visible.length > shown && <button className="min-h-11 rounded-md border px-4 text-sm" onClick={() => setShown(shown + 20)}>Xem thêm phiếu</button>}
  </section>;
}
