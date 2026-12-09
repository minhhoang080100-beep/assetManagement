import type { Equipment } from './types';
import type { SupplementFields } from './equipmentSubmissions';
import { equipmentTypeCode } from './equipmentProfile.ts';

const machineIdentityTypes = new Set(['MT', 'MI', 'MP', 'MF', 'MS', 'MC', 'ĐT', 'CM', 'MĐ', 'LAN', 'UPS', 'TV']);

export function assetMatchesText(asset: Equipment, text: string) {
  const term = text.trim().normalize('NFC').toLocaleLowerCase('vi');
  return !term || [asset.code, asset.legacyCode, asset.importedCode, asset.name, asset.department,
    asset.assetProfile?.values?.localName, asset.assetProfile?.values?.serial, asset.assetProfile?.values?.model, asset.assetProfile?.values?.manufacturer]
    .some(value => value?.normalize('NFC').toLocaleLowerCase('vi').includes(term));
}

export function profileGaps(asset: Equipment, fields: SupplementFields) {
  const values = asset.assetProfile?.values ?? {};
  const type = equipmentTypeCode(asset);
  const expected = Object.entries(fields.fieldsByType[type] ?? {});
  if (machineIdentityTypes.has(type)) {
    for (const key of ['manufacturer', 'model', 'serial']) {
      if (fields.commonFields[key]) expected.push([key, fields.commonFields[key]]);
    }
  }
  const missingTechnical = expected.filter(([key]) => !values[key]?.trim()).map(([, label]) => label);
  return {
    photo: !asset.images?.length && !asset.assetProfile?.photos?.length,
    location: ![values.observedLocation, values.tagLocation, values.locationId].some(value => value?.trim()),
    condition: !values.conditionNote?.trim(),
    technical: missingTechnical,
  };
}
