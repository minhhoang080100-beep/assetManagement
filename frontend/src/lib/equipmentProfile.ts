import type { Equipment } from './types';
import { EQUIPMENT_TYPE_MAP } from './constants.ts';

export const assessmentFields = ['operatingCondition', 'qualityGrade', 'conditionNote', 'departmentRecommendation', 'recommendationNote'] as const;
export type AssessmentField = typeof assessmentFields[number];

export function isAssessmentField(key: string): key is AssessmentField {
  return assessmentFields.some(field => field === key);
}

export function equipmentTypeCode(asset: Equipment) {
  const code = (asset.legacyCode || asset.code).match(/-([^.-]+)\.\d{2,4}-/)?.[1] || 'TB';
  return asset.assetProfile?.typeCode || (Object.hasOwn(EQUIPMENT_TYPE_MAP, code) ? code : 'TB');
}

type Change = NonNullable<NonNullable<Equipment['assetProfile']>['changes']>[number];
export type ProfileFact = Pick<Change, 'observedOn' | 'recordedAt' | 'source' | 'assessment' | 'username' | 'reportedBy' | 'reportedByName' | 'reportedDepartment' | 'equipmentDepartment'> & { value: string };

export function equipmentProfileOn(changes: Change[], day: string) {
  const facts = new Map<string, ProfileFact>();
  const components = new Map<string, ProfileFact>();
  const photos = new Map<string, ProfileFact>();
  const ordered = changes.filter(entry => entry.source && entry.observedOn && entry.observedOn <= day)
    .sort((a, b) => a.observedOn.localeCompare(b.observedOn) || String(a.recordedAt || '').localeCompare(String(b.recordedAt || '')));
  for (const entry of ordered) {
    const { observedOn, recordedAt, source, assessment, username, reportedBy, reportedByName, reportedDepartment, equipmentDepartment } = entry;
    for (const { key, before, after } of entry.fields) {
      const fact = { observedOn, recordedAt, source, assessment, username, reportedBy, reportedByName, reportedDepartment, equipmentDepartment, value: after };
      if (key === 'component' || key === 'photo') {
        const membership = key === 'component' ? components : photos;
        if (before) membership.delete(before);
        if (after) membership.set(after, fact);
      } else {
        // A previous value has no documented start date of its own.
        facts.set(key, fact);
      }
    }
  }
  return { facts, components, photos };
}
