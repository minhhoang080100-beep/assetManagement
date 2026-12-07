import { z } from 'zod';

const nonEmptyString = z.string().trim().min(1);
const inspectorName = nonEmptyString.max(200).regex(/^[^\r\n]+$/).optional();
const optionalNote = z.string().trim().max(3000).optional().or(z.literal(''));
const expectedRevision = z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)]).pipe(z.number().int().min(0));

const foundItem = z.object({
  expectedRevision,
  inspectorName,
  presence: z.literal('found').default('found'),
  actualStatus: z.enum(['Tốt', 'Đang sửa chữa', 'Kém phẩm chất']),
  condition: z.union([z.number(), nonEmptyString.transform(Number)]).pipe(z.number().min(0).max(100)),
  note: optionalNote,
  recommendation: z.enum(['Không', 'Sửa chữa', 'Thanh lý']),
});

export const updateInventoryItemResultSchema = z.union([foundItem, z.object({
  expectedRevision,
  inspectorName,
  presence: z.literal('missing'),
  note: nonEmptyString.max(3000),
})]);

export const inventoryExtraSchema = z.object({
  expectedRevision,
  inspectorName,
  equipmentName: nonEmptyString.max(500),
  equipmentCode: z.string().trim().max(200).optional(),
  note: nonEmptyString.max(3000),
});

export const inventoryRevisionSchema = z.object({ expectedRevision });

export const assignInventoryCountersSchema = z.object({
  expectedRevision,
  reason: nonEmptyString.max(500),
  counters: z.array(z.object({
    userId: z.string().regex(/^[a-f\d]{24}$/i).transform(value => value.toLowerCase()),
    identityVersion: z.number().int().nonnegative(),
  }).strict()).refine(people => new Set(people.map(person => person.userId)).size === people.length, 'Danh sách người kiểm đếm bị trùng.'),
}).strict();

export const completeInventoryAuditSchema = z.object({
  status: z.literal('Hoàn tất'),
  expectedRevision,
});

export const inventoryEquipmentCodeParamSchema = z.object({
  equipmentCode: nonEmptyString.max(200),
});
