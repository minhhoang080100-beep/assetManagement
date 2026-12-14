import type { Equipment } from '../lib/types';

const format = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 4 });
export default function InventoryConditionValue({ condition }: { condition: Equipment['inventoryCondition'] }) {
  if (!condition) return <span className="text-sm text-muted-foreground">Chưa có số liệu</span>;
  const { percent, previousPercent, period, basis, source } = condition;
  return <span className="inline-flex flex-col gap-0.5 text-sm">
    <span><strong className="font-semibold tabular-nums">{percent == null
      ? (source === 'omitted' ? 'Để trống' : 'Chưa có tỷ lệ')
      : format.format(percent) + '%'}</strong>
      {source === 'estimated' && basis !== 'purchased' && <span className="text-xs text-muted-foreground"> · Dự kiến</span>}
    </span>
    {basis === 'purchased' && <span className="text-xs text-muted-foreground">Mua năm {period}</span>}
    {previousPercent != null && <span className="text-xs text-muted-foreground">
      {period - 1}{basis === 'group' && ' (theo nhóm)'} · {format.format(previousPercent)}%
    </span>}
  </span>;
}
