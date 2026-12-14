import type { AuthUser, Equipment } from './types';

export const SUPPLEMENTS_PATH = '/api/equipment-supplements';
export const supplementQueryKey = ['equipment-submissions'] as const;
export const supplementFieldsQueryKey = ['equipment-submission-fields'] as const;

export type SupplementStatus = 'PENDING' | 'NEEDS_INFO' | 'ACCEPTED' | 'DISMISSED';

export interface SupplementFields {
  commonFields: Record<string, string>;
  fieldOptions?: Record<string, string[]>;
  fieldsByType: Record<string, Record<string, string>>;
}

export interface EquipmentSubmission {
  _id: string;
  equipmentId?: string;
  equipmentCode?: string;
  resolvedEquipmentId?: string;
  resolvedEquipmentCode?: string;
  equipmentName: string;
  department: string;
  submittedBy: string;
  submittedById: string;
  submittedByName: string;
  submittedDepartment: string;
  source: string;
  observedOn: string;
  values: Record<string, string>;
  photos: string[];
  status: SupplementStatus;
  revision: number;
  createdAt: string;
  updatedAt: string;
  reviewNote?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  acceptedFields?: string[];
  acceptedPhotos?: string[];
  history?: Array<Pick<EquipmentSubmission,
    'revision' | 'status' | 'source' | 'observedOn' | 'submittedBy' | 'submittedByName'
    | 'values' | 'photos' | 'reviewNote' | 'reviewedBy' | 'reviewedAt'> & { recordedAt?: string }>;
}

export function canSubmitEquipmentInfo(user: AuthUser, asset?: Equipment) {
  if (!['USER', 'MANAGER', 'HCTH'].includes(user.role)) return false;
  if (!asset) return Boolean(user.department);
  return Boolean(asset._id && asset.department) && !asset.archivedAt && asset.status !== 'Thanh lý'
    && (user.role === 'HCTH' || user.department === asset.department);
}
