import type { Equipment } from '../lib/types';
import { equipmentGrade, equipmentWorkflowStatus } from '../lib/equipmentCondition';

function statusColor({ status, condition }: Pick<Equipment, 'status' | 'condition'>) {
  switch (status) {
    case 'Tốt': return 'bg-green-100 text-green-700';
    case 'Đang sửa chữa': return 'bg-orange-100 text-orange-700';
    case 'Kém phẩm chất': return condition != null && condition >= 60
      ? 'bg-yellow-100 text-yellow-700' : 'bg-red-100 text-red-700';
    default: return 'bg-slate-100 text-slate-700';
  }
}

export default function EquipmentStatusBadge({ equipment }: { equipment: Pick<Equipment, 'status' | 'condition' | 'inventoryCondition' | 'verifiedCondition'> }) {
  const confirmed = equipment.verifiedCondition;
  if (confirmed?.qualityGrade || confirmed?.operatingCondition) {
    const grade = equipmentGrade(equipment);
    const workflow = equipmentWorkflowStatus(equipment);
    return <span className="inline-flex flex-col gap-0.5 text-sm">
      {grade !== 'Chưa đánh giá' && <strong className="font-medium">{grade}</strong>}
      {confirmed.operatingCondition && <span>{confirmed.operatingCondition}</span>}
      {grade === 'Chưa đánh giá' && !confirmed.operatingCondition && <span>Chưa đánh giá</span>}
      {workflow && <span className="text-xs font-medium text-muted-foreground">{workflow}</span>}
    </span>;
  }
  const basis = equipment.inventoryCondition?.basis;
  if (basis && basis !== 'purchased' && equipment.status == null && equipment.condition == null) {
    return <span className="text-xs text-muted-foreground">Chưa ghi trong hồ sơ</span>;
  }
  return <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${statusColor(equipment)}`}>
    {equipment.status ?? 'Chưa xác định'}{equipment.condition != null && ` (${equipment.condition}%)`}
  </span>;
}
