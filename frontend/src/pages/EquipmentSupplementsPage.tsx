import { useState } from 'react';
import { Link, Navigate, useOutletContext, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import EquipmentSubmissionForm from '../components/EquipmentSubmissionForm';
import EquipmentSubmissionWorklist, { type EquipmentSubmissionSummary } from '../components/EquipmentSubmissionWorklist';
import QueryErrorState from '../components/QueryErrorState';
import api from '../lib/api';
import { assetMatchesText, profileGaps } from '../lib/equipmentDirectory';
import {
  canSubmitEquipmentInfo, SUPPLEMENTS_PATH, supplementFieldsQueryKey, supplementQueryKey,
  type EquipmentSubmission, type SupplementFields,
} from '../lib/equipmentSubmissions';
import { getErrorMessage } from '../lib/errors';
import type { AuthUser, Equipment } from '../lib/types';

const control = 'mt-1 min-h-11 w-full rounded-md border bg-background px-3 py-2 text-sm';
const button = 'inline-flex min-h-11 items-center justify-center rounded-md border px-4 text-sm font-medium hover:bg-accent';
const filters = {
  all: 'Mọi hồ sơ cần bổ sung', photo: 'Thiếu ảnh', technical: 'Thiếu thông số theo loại', location: 'Thiếu vị trí',
  condition: 'Thiếu mô tả tình trạng', pending: 'Có phiếu chờ HCTH',
};
type Filter = keyof typeof filters;

function DeviceList({ assets, fields, submissions, onView }: {
  assets: Equipment[]; fields: SupplementFields; submissions: EquipmentSubmissionSummary[]; onView: (assetId: string) => void;
}) {
  const [text, setText] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [shown, setShown] = useState(20);
  const pending = new Set(submissions.filter(item => item.status === 'PENDING' && item.equipmentId).map(item => item.equipmentId));
  const rows = assets.filter(asset => asset._id && !asset.archivedAt && asset.status !== 'Thanh lý' && assetMatchesText(asset, text))
    .map(asset => ({ asset, gaps: profileGaps(asset, fields), pending: pending.has(asset._id) }))
    .filter(row => {
      if (filter === 'pending') return row.pending;
      if (filter === 'technical') return row.gaps.technical.length > 0;
      if (filter === 'all') return row.pending || row.gaps.photo || row.gaps.location || row.gaps.condition || row.gaps.technical.length > 0;
      return row.gaps[filter];
    });
  return <section className="space-y-3" aria-label="Danh sách thiết bị cần bổ sung">
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="text-sm font-medium">Tìm thiết bị
        <input type="search" className={control} placeholder="Tên, mã, model hoặc số sê-ri" value={text} onChange={e => { setText(e.target.value); setShown(20); }} />
      </label>
      <label className="text-sm font-medium">Nội dung cần bổ sung
        <select className={control} value={filter} onChange={e => { setFilter(e.target.value as Filter); setShown(20); }}>
          {Object.entries(filters).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
        </select>
      </label>
    </div>
    <p role="status" className="text-sm text-muted-foreground">{rows.length ? rows.length + ' thiết bị' : 'Chưa có thiết bị phù hợp.'}</p>
    <ul className="divide-y rounded-lg border">
      {rows.slice(0, shown).map(({ asset, gaps, pending: waiting }) => <li key={asset._id} className="flex flex-wrap items-center justify-between gap-3 p-3">
        <div className="min-w-0 flex-1 basis-64">
          <Link className="font-semibold text-primary hover:underline" to={'/equipment/' + encodeURIComponent(asset.code)}>{asset.name}</Link>
          <p className="text-sm text-muted-foreground">{asset.code} · {asset.department}</p>
          <p className="mt-1 text-sm">{[gaps.photo && filters.photo, gaps.location && filters.location, gaps.condition && filters.condition].filter(Boolean).join(' · ')}</p>
          {gaps.technical.length > 0 && <p className="text-sm">Thiếu thông số · {gaps.technical.join(', ')}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {waiting && asset._id && <button type="button" className={button} onClick={() => onView(asset._id!)}>Xem phiếu chờ</button>}
          {asset.department ? <Link className={button} to={'/equipment/' + encodeURIComponent(asset.code) + '?boSung=1'}>Bổ sung thông tin</Link> :
            <span className="text-sm text-muted-foreground">Chưa có đơn vị quản lý. Có thể gửi ghi nhận theo diện thiết bị chưa xác định.</span>}
        </div>
      </li>)}
    </ul>
    {rows.length > shown && <button className={button} onClick={() => setShown(shown + 20)}>Xem thêm thiết bị</button>}
  </section>;
}

function Supplements({ user }: { user: AuthUser }) {
  const hcth = user.role === 'HCTH';
  const [params, setParams] = useSearchParams();
  const worklist = params.get('view') === 'phieu';
  const assetId = params.get('asset') || '';
  const [department, setDepartment] = useState(hcth ? '' : user.department);
  const [editingSubmission, setEditor] = useState<EquipmentSubmission | null>(null);
  const editor = params.get('new') === '1' && canSubmitEquipmentInfo(user) ? 'unknown' : editingSubmission;
  const equipment = useQuery({ queryKey: ['equipments'], queryFn: () => api.get<Equipment[]>('/api/equipments') });
  const proposals = useQuery({ queryKey: [...supplementQueryKey, 'summary', user.username, user.department, user.role],
    queryFn: () => api.get<EquipmentSubmissionSummary[]>(SUPPLEMENTS_PATH + '?summary=1') });
  const config = useQuery({ queryKey: supplementFieldsQueryKey, queryFn: () => api.get<SupplementFields>(SUPPLEMENTS_PATH + '/fields') });
  const failed = [equipment, proposals, config].filter(query => query.isError);
  if (failed.length) return <QueryErrorState message={getErrorMessage(failed[0].error, 'Chưa tải được hồ sơ thiết bị hoặc phiếu bổ sung.')}
    onRetry={() => { failed.forEach(query => { void query.refetch(); }); }} isRetrying={failed.some(query => query.isFetching)} />;
  if (!equipment.data || !proposals.data || !config.data) return <p role="status" className="p-4">Đang tải hồ sơ thiết bị…</p>;
  const allAssets = equipment.data.filter(asset => hcth || asset.department === user.department);
  const allProposals = proposals.data.filter(item => hcth || item.department === user.department);
  const assets = department ? allAssets.filter(asset => asset.department === department) : allAssets;
  const items = department ? allProposals.filter(item => item.department === department) : allProposals;
  const departments = [...new Set([...allAssets.map(asset => asset.department), ...allProposals.map(item => item.department)].filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'vi'));
  const finish = () => {
    setEditor(null); setDepartment(hcth ? '' : user.department); setParams({ view: 'phieu' });
  };
  return <div className="mx-auto max-w-6xl space-y-4">
    <Link className="text-sm font-medium text-primary hover:underline" to="/equipment">Danh mục thiết bị</Link>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-semibold">Thiết bị cần bổ sung</h1>
      {!editor && canSubmitEquipmentInfo(user) && <button type="button" className={button} onClick={() => setParams({ new: '1' })}>Ghi nhận thiết bị chưa xác định</button>}
    </div>
    {editor ? <EquipmentSubmissionForm key={typeof editor === 'string' ? editor : editor._id} user={user}
      asset={typeof editor === 'string' ? undefined : allAssets.find(asset => asset._id === editor.equipmentId)}
      submission={typeof editor === 'string' ? undefined : editor} onDone={finish} onCancel={() => {
        setEditor(null);
        if (editor === 'unknown') setParams({}, { replace: true });
      }} /> : <>
      <nav aria-label="Hồ sơ và phiếu bổ sung" className="flex flex-wrap gap-2 border-b pb-3">
        <button className={button + (!worklist ? ' bg-muted' : '')} aria-pressed={!worklist} onClick={() => setParams({})}>Danh sách thiết bị</button>
        <button className={button + (worklist ? ' bg-muted' : '')} aria-pressed={worklist} onClick={() => setParams({ view: 'phieu' })}>Phiếu bổ sung</button>
      </nav>
      {hcth ? <label className="block max-w-md text-sm font-medium">Đơn vị
        <select className={control} value={department} onChange={e => { setDepartment(e.target.value); if (assetId) setParams({ view: 'phieu' }); }}>
          <option value="">Tất cả đơn vị</option>{departments.map(name => <option key={name}>{name}</option>)}
        </select>
      </label> : <p className="text-sm text-muted-foreground">{user.department}</p>}
      {assetId && worklist && <div className="flex flex-wrap items-center gap-2 text-sm">
        <p>Phiếu của thiết bị · {allAssets.find(asset => asset._id === assetId)?.code || 'Đã chọn'}</p>
        <button type="button" className={button} onClick={() => setParams({ view: 'phieu' })}>Xem tất cả phiếu</button>
      </div>}
      {worklist ? <EquipmentSubmissionWorklist key={department + '/' + assetId} user={user} assets={allAssets} submissions={items} fields={config.data}
        onResubmit={setEditor} assetId={assetId} /> :
        <DeviceList key={department} assets={assets} fields={config.data} submissions={items} onView={id => setParams({ view: 'phieu', asset: id })} />}
    </>}
  </div>;
}

export default function EquipmentSupplementsPage() {
  const { user } = useOutletContext<{ user: AuthUser }>();
  if (user.role !== 'HCTH' && !canSubmitEquipmentInfo(user)) return <Navigate to="/equipment" replace />;
  return <Supplements key={user.username + '/' + user.department + '/' + user.role} user={user} />;
}
