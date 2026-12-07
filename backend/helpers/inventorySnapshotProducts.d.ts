export function inventoryProductPreview(items: {
  equipmentCode: string;
  equipmentName: string;
  department: string;
  specs?: string;
}[]): { name: string; quantity: number; specs?: string }[];
