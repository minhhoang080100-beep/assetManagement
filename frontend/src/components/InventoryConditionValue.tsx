import type { Equipment } from '../lib/types';

const format = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 4 });
const sources = {
  manual: 'HCTH điều chỉnh',
  recorded: 'Theo sổ kiểm kê',
  estimated: 'Dự kiến',
  omitted: 'HCTH điều chỉnh',
  unresolved: 'Chờ đối chiếu',
};

export default function InventoryConditionValue({ condition }: { condition: Equipment['inventoryCondition'] }) {
  if (!condition) return <span className="text-sm text-muted-foreground">Chưa có số liệu</span>;
  if (condition.source === 'unresolved') return <span className="text-sm">Chờ đối chiếu</span>;
  return <span className="inline-flex flex-col">
    <strong className="font-semibold tabular-nums">{condition.percent == null ? 'Để trống' : format.format(condition.percent) + '%'}</strong>
    <span className="text-xs text-muted-foreground">{sources[condition.source]}</span>
  </span>;
}
