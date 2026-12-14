export const siteIds = ['A7', 'VPC', 'BT', 'CL'] as const;
export type AssetSite = (typeof siteIds)[number];

export const siteNames: Record<AssetSite, string> = {
  A7: 'A7',
  VPC: 'Văn phòng cảng',
  BT: 'Bến Thủy',
  CL: 'Cửa Lò',
};

function normalizeSite(value: string) {
  return value.normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('vi');
}

const sitesByKey = new Map<string, AssetSite>([['vp', 'VPC']]);
for (const id of siteIds) {
  sitesByKey.set(normalizeSite(id), id);
  sitesByKey.set(normalizeSite(siteNames[id]), id);
}

export function readAssetSite(value: string | null): AssetSite | null {
  return value ? sitesByKey.get(normalizeSite(value)) ?? null : null;
}

export function getDepartmentSite(department?: string | null): AssetSite | null {
  const owner = department?.split(/[-–—]/u, 1)[0];
  return readAssetSite(owner ?? null);
}
