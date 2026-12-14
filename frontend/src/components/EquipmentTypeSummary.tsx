import { useId, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { Equipment } from '../lib/types';

const countFormat = new Intl.NumberFormat('vi-VN');
const previewSize = 6;
const featured = ['Máy tính', 'Máy in'];

interface Props {
  groups: ReadonlyMap<string, Equipment[]>;
  total: number;
  hasFilters: boolean;
  loading: boolean;
  selected: string | null;
  onSelect: (type: string | null) => void;
}

export default function EquipmentTypeSummary({ groups, total, hasFilters, loading, selected, onSelect }: Props) {
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const ranked = [...groups.keys()].sort((a, b) =>
    groups.get(b)!.length - groups.get(a)!.length || a.localeCompare(b, 'vi'));
  const ordered = [...new Set([...featured.filter(type => groups.has(type)), ...ranked])];
  const visible = ordered.slice(0, expanded ? ordered.length : previewSize);
  if (selected && !visible.includes(selected)) visible.push(selected);

  return (
    <section aria-label="Số lượng theo loại thiết bị" className="rounded-xl border bg-card p-4 text-card-foreground shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <div>
          <h2 className="font-semibold">Số lượng theo loại thiết bị</h2>
          {hasFilters && <p className="mt-1 text-sm text-muted-foreground">Theo bộ lọc đang chọn</p>}
        </div>
        {!loading && (
          <button type="button" aria-pressed={selected === null} onClick={() => onSelect(null)}
            className="inline-flex min-h-11 items-center gap-2 rounded-md px-2 text-sm text-primary hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring">
            Tất cả <strong className="tabular-nums">{countFormat.format(total)}</strong>
          </button>
        )}
      </div>
      {loading ? <p role="status" className="mt-2 text-sm text-muted-foreground">Đang tính số lượng…</p> : (
        <>
          {visible.length > 0 ? (
            <ul id={listId} className="mt-2 grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
              {visible.map(type => (
                <li key={type}>
                  <button type="button" aria-pressed={selected === type}
                    onClick={() => onSelect(selected === type ? null : type)}
                    className="flex h-full min-h-11 w-full items-center justify-between gap-2 rounded-md border px-3 py-2 text-left text-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-primary aria-pressed:bg-accent aria-pressed:font-semibold">
                    <span>{type}</span>
                    <strong className="tabular-nums">{countFormat.format(groups.get(type)?.length ?? 0)}</strong>
                  </button>
                </li>
              ))}
            </ul>
          ) : <p className="mt-2 text-sm text-muted-foreground">Không có thiết bị phù hợp với bộ lọc.</p>}
          {ordered.length > previewSize && (
            <button type="button" aria-expanded={expanded} aria-controls={listId} onClick={() => setExpanded(!expanded)}
              className="mt-1 inline-flex min-h-11 items-center gap-1.5 rounded-sm px-1 text-sm font-medium text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring">
              {expanded ? 'Thu gọn' : `Xem đủ ${ordered.length} loại`}
              <ChevronDown aria-hidden="true" className={`h-4 w-4 ${expanded ? 'rotate-180' : ''}`} />
            </button>
          )}
        </>
      )}
    </section>
  );
}
