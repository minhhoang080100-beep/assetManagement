import { z } from 'zod';

const nonEmptyString = z.string().trim().min(1);
const optionalNote = z.string().trim().max(3000).optional().or(z.literal(''));
const expectedRevision = z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)]).pipe(z.number().int().min(0));

const foundItem = z.object({
  expectedRevision,
  presence: z.literal('found').default('found'),
  actualStatus: z.enum(['Tốt', 'Đang sửa chữa', 'Kém phẩm chất']),
  condition: z.union([z.number(), nonEmptyString.transform(Number)]).pipe(z.number().min(0).max(100)),
  note: optionalNote,
  recommendation: z.enum(['Không', 'Sửa chữa', 'Thanh lý']),
});

export const updateInventoryItemResultSchema = z.union([foundItem, z.object({
  expectedRevision,
  presence: z.literal('missing'),
  note: nonEmptyString.max(3000),
})]);

export const inventoryExtraSchema = z.object({
  expectedRevision,
  equipmentName: nonEmptyString.max(500),
  equipmentCode: z.string().trim().max(200).optional(),
  note: nonEmptyString.max(3000),
});

export const inventoryRevisionSchema = z.object({ expectedRevision });

export const completeInventoryAuditSchema = z.object({
  status: z.literal('Hoàn tất'),
  expectedRevision,
});

export const inventoryEquipmentCodeParamSchema = z.object({
  equipmentCode: nonEmptyString.max(200),
});
