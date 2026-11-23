import { z } from 'zod';

const nonEmptyString = z.string().trim().min(1);
const optionalNote = z.string().trim().max(3000).optional().or(z.literal(''));
const expectedRevision = z.coerce.number().int().min(0);

export const updateInventoryItemResultSchema = z.object({
  expectedRevision,
  actualStatus: z.enum(['Tốt', 'Đang sửa chữa', 'Kém phẩm chất']),
  condition: z.coerce.number().min(0).max(100),
  note: optionalNote,
  recommendation: z.enum(['Không', 'Sửa chữa', 'Thanh lý']),
});

export const completeInventoryAuditSchema = z.object({
  status: z.literal('Hoàn tất'),
  expectedRevision,
});

export const inventoryEquipmentCodeParamSchema = z.object({
  equipmentCode: nonEmptyString.max(200),
});
