import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import api from '../lib/api';

type PendingRow = {
  sheet: string;
  sourceRef: string;
  name: string;
  sourceDepartment: string;
  reason: string;
  quantity: number;
};

const siteNames: Record<string, string> = { VP: 'Văn phòng Cảng', CL: 'Cửa Lò', BT: 'Bến Thủy', A7: 'A7' };
const searchKey = (value: string) => value.toLocaleLowerCase('vi').normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'd').trim();

export default function PendingCatalog2025() {
  const [search, setSearch] = useState('');
  const query = useQuery({
    queryKey: ['equipment-catalog-pending', 2025],
    queryFn: () => api.get<{ totalQuantity: number; rows: PendingRow[] }>('/api/equipments/catalog/pending-2025'),
  });
  if (query.isError) return <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border bg-card px-4 text-sm">
    <span>Không tải được danh sách chờ xác minh từ sổ 2025.</span>
    <button type="button" disabled={query.isFetching} className="min-h-11 font-medium underline"
      onClick={() => { void query.refetch(); }}>Tải lại</button>
  </div>;
  if (!query.data?.rows.length) return null;

  const term = searchKey(search);
  const rows = query.data.rows.filter(row => searchKey([row.name, row.sourceDepartment, row.sourceRef, siteNames[row.sheet] || row.sheet].join(' ')).includes(term));
  return <details className="rounded-lg border bg-card px-4">
    <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold">
      Chờ xác minh theo sổ 2025 ({query.data.totalQuantity} vị trí, {query.data.rows.length} dòng sổ)
    </summary>
    <div className="space-y-3 pb-4 text-sm">
      <label className="block max-w-lg">Tìm theo tên thiết bị, phòng hoặc dòng sổ
        <input type="search" value={search} onChange={e => setSearch(e.target.value)}
          className="mt-1 block min-h-11 w-full rounded-md border bg-background px-3" />
      </label>
      {rows.length ? <div role="region" aria-label="Danh sách chờ xác minh" tabIndex={0}
        className="max-h-96 overflow-y-auto rounded-md border">
        <ul className="divide-y">
          {rows.map(row => <li key={JSON.stringify([row.sourceRef, row.name, row.sourceDepartment, row.reason])}
            className="space-y-1 px-3 py-2">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <strong>{row.name}</strong><span>Số lượng <strong>{row.quantity}</strong></span>
            </div>
            <p>{siteNames[row.sheet] || row.sheet} – {row.sourceDepartment} ({row.sourceRef})</p>
            <p className="text-muted-foreground">{row.reason}</p>
          </li>)}
        </ul>
      </div> : <p role="status">Không có dòng sổ phù hợp.</p>}
    </div>
  </details>;
}
