import { z } from 'zod';

const nonEmptyString = z.string().trim().min(1);
const requiredInspectorName = nonEmptyString.max(200).regex(/^[^\r\n]+$/);
const inspectorName = requiredInspectorName.optional();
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
  actualQuantity: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  unit: z.string().trim().max(100).optional(),
  note: optionalNote,
});

export const inventoryRevisionSchema = z.object({ expectedRevision });
const fieldLocation = nonEmptyString.max(500);
const identityEvidence = nonEmptyString.max(500);
const tagCode = nonEmptyString.max(200);
export const fieldItemSchema = z.discriminatedUnion('method', [
  z.object({ expectedRevision, method: z.literal('tag'), location: fieldLocation, tag: tagCode, note: optionalNote }).strict(),
  z.object({ expectedRevision, method: z.literal('evidence'), location: fieldLocation, evidence: identityEvidence, note: optionalNote }).strict(),
  z.object({ expectedRevision, method: z.literal('missing'), location: fieldLocation, note: nonEmptyString.max(3000) }).strict(),
]);
export const fieldObservationSchema = z.object({
  expectedRevision, equipmentName: nonEmptyString.max(500), location: fieldLocation,
  tag: tagCode.optional(), serial: nonEmptyString.max(200).optional(), evidence: identityEvidence,
  photo: z.string().regex(/^\/uploads\/[A-Za-z0-9][A-Za-z0-9._-]{0,247}\.(?:jpe?g|png|gif|webp)$/i).optional(),
}).strict();
export const roomCountRevisionSchema = inventoryRevisionSchema.extend({ location: fieldLocation.optional() }).strict();
const resolution = { expectedRevision, reason: nonEmptyString.max(1000) };
export const resolveFieldObservationSchema = z.discriminatedUnion('outcome', [
  z.object({ ...resolution, outcome: z.literal('matched'), reportId: z.string().regex(/^[a-f\d]{24}$/i), equipmentCode: tagCode,
    targetRevision: expectedRevision, verifiedSerial: nonEmptyString.max(200).optional(), tagCorrection: z.object({
      observedTag: tagCode, verifiedCode: tagCode, evidence: nonEmptyString.max(1000),
    }).strict().optional() }).strict(),
  z.object({ ...resolution, outcome: z.literal('extra') }).strict(),
  z.object({ ...resolution, outcome: z.literal('excluded') }).strict(),
]);
export const inventoryInspectorCorrectionSchema = z.object({
  expectedRevision, kind: z.enum(['item', 'extra', 'group', 'ledger']), key: nonEmptyString.max(200),
  inspectorName: requiredInspectorName,
}).strict();

const quantity = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const productCountSchema = z.object({
  expectedRevision, actualQuantity: quantity, location: fieldLocation.optional(), unit: z.string().trim().max(100).optional(), note: optionalNote,
  inspectorName: z.preprocess(value => typeof value === 'string' && !value.trim() ? undefined : value, inspectorName),
}).strict();
const ledgerLineSchema = z.object({
  reference: nonEmptyString.max(200),
  name: nonEmptyString.max(500),
  unit: z.string().trim().max(100).optional(),
  bookQuantity: quantity.nullable(),
  mode: z.enum(['coded', 'bulk']),
  equipmentCodes: z.array(nonEmptyString.max(200)).default([]),
  extraIds: z.array(z.string().regex(/^[a-f\d]{24}$/i).transform(value => value.toLowerCase())).default([]),
}).strict();

export const editQuantityLineSchema = ledgerLineSchema.extend({ expectedRevision }).strict();
export const importQuantityLedgerSchema = z.object({
  expectedRevision, lines: z.array(ledgerLineSchema).min(1).max(1000),
}).strict();
export const countQuantityLineSchema = z.object({
  expectedRevision, confirmed: z.boolean(), countedQuantity: quantity.optional(), inspectorName, note: optionalNote,
}).strict();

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
