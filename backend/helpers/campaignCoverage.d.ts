export function missingCampaignAreas(
  departments: readonly string[],
  locations: readonly { id: string; label: string }[],
  rooms: readonly { department: string; locationId?: string }[],
): Array<{ kind: 'department' | 'location'; key: string; label: string }>;
