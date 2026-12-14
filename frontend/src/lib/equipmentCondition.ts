import type { Equipment } from './types';

type Condition = Pick<Equipment, 'verifiedCondition' | 'status' | 'condition'>;

export function equipmentGrade(asset: Condition) {
  if (asset.verifiedCondition?.qualityGrade) return asset.verifiedCondition.qualityGrade;
  if (asset.status === 'Kém phẩm chất') return asset.status;
  if (asset.status === 'Tốt') {
    const operation = asset.verifiedCondition?.operatingCondition;
    if (!operation || operation === 'Hoạt động bình thường') return 'Còn tốt';
  }
  return 'Chưa đánh giá';
}

export function equipmentWorkflowStatus(asset: Condition) {
  return asset.status === 'Đang sửa chữa' || asset.status === 'Thanh lý' ? asset.status : null;
}

export function equipmentOperatingWell(asset: Condition) {
  const operation = asset.verifiedCondition?.operatingCondition;
  if (equipmentWorkflowStatus(asset) || (operation && operation !== 'Hoạt động bình thường')) return false;
  const grade = equipmentGrade(asset);
  return grade === 'Còn tốt' || (grade === 'Chưa đánh giá' && operation === 'Hoạt động bình thường');
}
