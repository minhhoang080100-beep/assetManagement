import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import api from '../lib/api';
import { formatStoredDate } from '../lib/storedDate';
import { countButton, countInput } from './InventoryCountForms';

interface Row {
  code: string; legacyCode?: string; name: string; department?: string; custodian?: string; holder?: string; location?: string;
  overdue: boolean; pendingHandover: boolean; due?: string; verifiedTag: boolean; verifiedYear: boolean;
  verifiedPrice: number | null; seenOn?: string; reportId?: string; status?: string;
}
const filters: Record<string, (r: Row) => boolean> = {
  'Tất cả thiết bị': () => true, 'Chưa xác nhận tem': r => !r.verifiedTag,
  'Chưa xác minh năm mua': r => !r.verifiedYear, 'Quá hạn trả': r => r.overdue,
  'Chờ nhận bàn giao': r => r.pendingHandover, 'Đang sửa chữa': r => r.status === 'Đang sửa chữa',
};

export default function AssetTrackingPanel() {
  const [open, setOpen] = useState(false);
  const [department, setDepartment] = useState('');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('Tất cả thiết bị');
  const [limit, setLimit] = useState(30);
  const query = useQuery({ queryKey: ['asset-tracking'], enabled: open, staleTime: 0,
    queryFn: () => api.get<{ at: string; rows: Row[] }>('/api/asset-tracking') });
  const all = query.data?.rows ?? [];
  const scoped = all.filter(r => !department || r.department === department);
  const needle = search.trim().toLocaleLowerCase('vi');
  const rows = scoped.filter(filters[filter]).filter(r => !needle || [r.code, r.legacyCode, r.name, r.holder, r.custodian, r.location]
    .some(v => v?.toLocaleLowerCase('vi').includes(needle)));
  const priced = scoped.filter(r => r.verifiedPrice != null);
  return <details className="rounded-xl border bg-card p-4" open={open} onToggle={e => setOpen(e.currentTarget.open)}>
    <summary className="min-h-11 cursor-pointer py-2 font-semibold">Tra cứu thiết bị toàn Công ty</summary>
    {open && query.isPending && <p role="status">Đang tổng hợp hồ sơ thiết bị…</p>}
    {open && query.isError && <button className={countButton} onClick={() => void query.refetch()}>Tải lại báo cáo</button>}
    {open && query.data && <div className="space-y-3 text-sm"><p>Tại {new Date(query.data.at).toLocaleString('vi-VN')} · {scoped.length} thiết bị đang quản lý · {scoped.filter(r => r.verifiedTag).length} tem đã xác nhận.</p>
      <p>{priced.length}/{scoped.length} hồ sơ có đơn giá đã xác minh{priced.length > 0 && ' · Cộng ' + priced.reduce((n, r) => n + r.verifiedPrice!, 0).toLocaleString('vi-VN') + ' đồng'}.</p>
      <div className="grid gap-2 sm:grid-cols-3">
        <label>Đơn vị quản lý<select className={countInput} value={department} onChange={e => { setDepartment(e.target.value); setLimit(30); }}>
          <option value="">Toàn Công ty</option>{[...new Set(all.map(r => r.department).filter(Boolean))].map(d => <option key={d}>{d}</option>)}</select></label>
        <label>Tình trạng cần theo dõi<select className={countInput} value={filter} onChange={e => { setFilter(e.target.value); setLimit(30); }}>
          {Object.entries(filters).map(([name, test]) => <option key={name} value={name}>{name} ({scoped.filter(test).length})</option>)}</select></label>
        <label>Tìm tên, mã, bên giữ hoặc nơi thực thấy<input className={countInput} value={search} onChange={e => { setSearch(e.target.value); setLimit(30); }} /></label>
      </div>
      <p>{rows.length} thiết bị phù hợp</p>
      <ul className="divide-y">{rows.slice(0, limit).map(r => <li key={r.code} className="space-y-1 py-3">
        <Link className="font-medium underline" to={'/equipment/' + encodeURIComponent(r.code)}>{r.name} · {r.code}</Link>
        <p>Đơn vị quản lý · {r.department || 'Chưa xác định'}{r.custodian && ' · Người phụ trách ' + r.custodian}</p>
        <p>Bên giữ theo phiếu · {r.holder || 'Chưa có giao nhận xác nhận'}{r.due && ' · Hạn trả ' + formatStoredDate(r.due)}</p>
        <p>Nơi thực thấy · {r.location || 'Chưa xác minh'}{r.seenOn && ' · ' + formatStoredDate(r.seenOn)}</p>
        <div className="flex flex-wrap gap-3"><Link className="underline" to={'/movements?code=' + encodeURIComponent(r.code)}>Phiếu bàn giao</Link>
          {r.reportId && <Link className="underline" to={'/inventory?report=' + r.reportId}>Biên bản thực thấy</Link>}</div>
      </li>)}</ul>
      {rows.length > limit && <button className={countButton} onClick={() => setLimit(limit + 30)}>Xem thêm thiết bị</button>}
    </div>}
  </details>;
}
