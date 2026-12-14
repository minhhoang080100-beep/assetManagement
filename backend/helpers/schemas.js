import { z } from 'zod';
import { VALID_EQUIPMENT_TYPES } from './constants.js';
import { MAINTENANCE_CLOSED_WITH_REPAIR } from './maintenanceStatus.js';
import { BCRYPT_MAX_PASSWORD_BYTES, isBcryptSafePassword } from './passwordPolicy.js';

const nonEmptyString = z.string().trim().min(1);
const optionalString = z.string().trim().optional().or(z.literal(''));
// Passwords are opaque credentials. Do not trim them: create/reset/change and
// later login must compare the exact same byte sequence, including any
// deliberate leading or trailing spaces.
const passwordInput = z.string().min(1).max(200);
const strongPasswordSchema = z.string()
  .min(12, 'Mật khẩu phải có ít nhất 12 ký tự')
  .max(200)
  .refine(
    isBcryptSafePassword,
    `Mật khẩu không được vượt quá ${BCRYPT_MAX_PASSWORD_BYTES} byte UTF-8`,
  )
  .refine((value) => /[A-Za-zÀ-ỹ]/u.test(value), 'Mật khẩu phải có ít nhất một chữ cái')
  .refine((value) => /\d/.test(value), 'Mật khẩu phải có ít nhất một chữ số')
  .refine((value) => /[^\p{L}\p{N}\s]/u.test(value), 'Mật khẩu phải có ít nhất một ký tự đặc biệt');
const mongoId = z.string().trim().regex(/^[0-9a-fA-F]{24}$/, 'ID không hợp lệ');
const dateOrDateTime = z.string().datetime().or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày không hợp lệ'));
const approvalDelegationSchema = z.object({
  isActive: z.boolean(),
  reference: optionalString,
  validFrom: dateOrDateTime.optional().or(z.literal('')),
  validUntil: dateOrDateTime.optional().or(z.literal('')),
  scopes: z.array(z.enum(['PROCUREMENT', 'REPAIR', 'MAINTENANCE', 'DISPOSAL'])).max(4),
}).superRefine((data, ctx) => {
  if (!data.isActive) return;
  if (!data.reference) ctx.addIssue({ code: 'custom', path: ['reference'], message: 'Cần số/văn bản ủy quyền.' });
  if (!data.validFrom) ctx.addIssue({ code: 'custom', path: ['validFrom'], message: 'Cần ngày bắt đầu ủy quyền.' });
  if (!data.validUntil) ctx.addIssue({ code: 'custom', path: ['validUntil'], message: 'Cần ngày kết thúc ủy quyền.' });
  if (data.scopes.length === 0) ctx.addIssue({ code: 'custom', path: ['scopes'], message: 'Cần ít nhất một phạm vi ủy quyền.' });
  if (new Set(data.scopes).size !== data.scopes.length) {
    ctx.addIssue({ code: 'custom', path: ['scopes'], message: 'Phạm vi ủy quyền không được lặp.' });
  }
  if (data.validFrom && data.validUntil && new Date(data.validFrom) > new Date(data.validUntil)) {
    ctx.addIssue({ code: 'custom', path: ['validUntil'], message: 'Ngày kết thúc phải sau ngày bắt đầu.' });
  }
});

export const equipmentStatusSchema = z.enum(['Tốt', 'Đang sửa chữa', 'Kém phẩm chất', 'Thanh lý']);
const operationalEquipmentStatusSchema = z.enum(['Tốt', 'Kém phẩm chất']);
export const repairStatusSchema = z.enum(['Chờ duyệt', 'Đã tiếp nhận', 'TGĐ phê duyệt', 'Từ chối', 'Đang sửa chữa', 'Đã hoàn thành']);
export const procurementStatusSchema = z.enum(['Chờ duyệt', 'Đã lập kế hoạch', 'TGĐ phê duyệt', 'Từ chối', 'Đang thực hiện', 'Hoàn tất', 'Đã nhập kho']);
export const procurementPlanStatusSchema = z.enum(['Đang lập', 'Chờ duyệt', 'TGĐ phê duyệt', 'Từ chối']);
export const maintenancePlanStatusSchema = z.enum(['Đang lập', 'Chờ duyệt', 'TGĐ phê duyệt', 'Từ chối', 'Đã thực hiện', MAINTENANCE_CLOSED_WITH_REPAIR]);
export const procurementTypeSchema = z.enum(['Định kỳ', 'Đột xuất']);
export const userRoleSchema = z.enum(['ADMIN', 'HCTH', 'MANAGER', 'USER', 'DIRECTOR', 'DEPUTY_DIRECTOR']);
const targetYearSchema = z.coerce.number().int().min(2020).max(2100).optional();

export const idParamSchema = z.object({ id: mongoId });

export const createEquipmentSchema = z.object({
  requestId: z.string().uuid().optional(),
  code: z.string().trim().max(0, 'Mã thiết bị do hệ thống cấp khi lưu. Để lưu mã từ sổ cũ, hãy nhập danh mục từ Excel.').optional(),
  name: nonEmptyString,
  specs: optionalString,
  department: nonEmptyString,
  // Workflow-owned states are never accepted by the day-to-day create/import API.
  // "Đang sửa chữa" belongs to a repair request and "Thanh lý" belongs to an
  // approved disposal request.
  status: operationalEquipmentStatusSchema.optional(),
  condition: importedNumber(z.number().min(0).max(100)).optional(),
  purchaseYear: importedNumber(z.number().int().min(1990).max(2100)).optional(),
  price: importedNumber(z.number().min(0)).optional(),
  typeCode: z.enum(VALID_EQUIPMENT_TYPES).optional(),
  images: z.array(z.string().trim()).optional(),
});

export const updateEquipmentSchema = createEquipmentSchema.pick({
  name: true,
  specs: true,
  department: true,
  status: true,
  condition: true,
  purchaseYear: true,
  price: true,
  images: true,
}).partial();

// A blank catalog cell means the source did not supply that fact. Preserve
// null through validation and insertMany instead of applying creation defaults.
function importedNumber(range) {
  return z.preprocess((value) => {
    if (typeof value !== 'string') return value;
    const text = value.trim();
    if (!text) return null;
    return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text) ? Number(text) : text;
  }, range.nullable());
}

export const bulkEquipmentSchema = z.array(createEquipmentSchema.omit({ requestId: true }).extend({
  code: z.string().trim().max(200).default(''),
  status: z.preprocess((value) => typeof value === 'string' ? value.trim() || null : value,
    operationalEquipmentStatusSchema.nullable()).default(null),
  condition: importedNumber(z.number().min(0).max(100)).default(null),
  price: importedNumber(z.number().min(0)).default(null),
  purchaseYear: importedNumber(z.number().int().min(1990).max(2100)).default(null),
}).omit({ typeCode: true })).min(1).max(1000);

export const equipmentImportRequestSchema = z.union([
  bulkEquipmentSchema,
  z.object({ items: bulkEquipmentSchema, importId: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
]);

export const createRepairSchema = z.object({
  equipmentId: mongoId,
  recommendation: z.object({ id: mongoId, expectedProfileRevision: z.number().int().nonnegative() }).strict().optional(),
  issue: nonEmptyString.max(3000),
  requestType: z.enum(['Sửa chữa', 'Thay thế linh kiện']).default('Sửa chữa'),
  requesterName: nonEmptyString.max(200),
  attachment: optionalString,
});

const acceptanceSchema = z.object({
  testedBy: nonEmptyString.max(200),
  receiverName: nonEmptyString.max(200),
  technicalCondition: nonEmptyString.max(1000),
  testResult: z.enum(['Đạt', 'Không đạt']),
  acceptanceNote: nonEmptyString.max(3000),
  acceptanceDate: dateOrDateTime,
  attachment: nonEmptyString.max(2000),
});

export const updateRepairSchema = z.object({
  status: repairStatusSchema,
  assignedTo: z.string().trim().max(200).optional(),
  rejectionReason: z.string().trim().max(3000).optional().or(z.literal('')),
  hcthAssessment: z.enum(['Đúng thực tế', 'Khác']).optional(),
  hcthAssessmentNote: optionalString,
  hcthProposal: optionalString,
  solution: optionalString,
  cost: z.coerce.number().min(0).optional(),
  performedBy: optionalString,
  completedDate: dateOrDateTime.optional(),
  acceptance: acceptanceSchema.optional(),
}).superRefine((data, ctx) => {
  if (data.status === 'Từ chối' && !data.rejectionReason) {
    ctx.addIssue({
      code: 'custom',
      path: ['rejectionReason'],
      message: 'Cần nhập lý do từ chối.',
    });
  }
});

const procurementItemSchema = z.object({
  name: nonEmptyString.max(500),
  unit: optionalString.default('Cái'),
  quantity: z.coerce.number().int().min(1).max(1000),
  specs: optionalString,
  estimatedPrice: z.coerce.number().min(0),
});

const quotationSchema = z.object({
  supplier: nonEmptyString.max(300),
  price: z.coerce.number().positive('Giá báo phải lớn hơn 0.'),
  attachment: nonEmptyString.max(2000),
  note: optionalString,
});

export const createProcurementSchema = z.object({
  title: nonEmptyString.max(500),
  reason: nonEmptyString.max(3000),
  requesterName: nonEmptyString.max(200),
  // Chỉ giữ để tương thích client cũ; route luôn tự tính lại từ items.
  estimatedCost: z.coerce.number().min(0).optional(),
  items: z.array(procurementItemSchema).min(1).max(200),
  procurementType: procurementTypeSchema.default('Đột xuất'),
  targetYear: targetYearSchema,
  attachment: optionalString,
  lateReason: optionalString,
});

export const updateProcurementSchema = z.object({
  status: procurementStatusSchema,
  hcthOpinion: optionalString,
  rejectionReason: z.string().trim().max(3000).optional().or(z.literal('')),
}).strict().superRefine((data, ctx) => {
  if (data.status === 'Từ chối' && !data.rejectionReason) {
    ctx.addIssue({
      code: 'custom',
      path: ['rejectionReason'],
      message: 'Phải ghi rõ lý do và yêu cầu điều chỉnh khi từ chối.',
    });
  }
});

export const procurementCommercialSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  selectedSupplier: nonEmptyString.max(300),
  quotations: z.array(quotationSchema).max(10).optional(),
  contractNumber: nonEmptyString.max(300).optional(),
  contractAttachment: nonEmptyString.max(2000).optional(),
}).strict();

export const procurementContractDecisionSchema = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('APPROVE'), expectedRevision: z.number().int().positive() }).strict(),
  z.object({ decision: z.literal('RETURN'), expectedRevision: z.number().int().positive(), reason: nonEmptyString.max(3000) }).strict(),
]);

export const reviseRejectedProcurementSchema = createProcurementSchema.pick({
  title: true,
  reason: true,
  requesterName: true,
  items: true,
  attachment: true,
});

const itemAcceptanceSchema = z.object({
  itemId: mongoId,
  typeCode: z.enum(VALID_EQUIPMENT_TYPES).optional(),
  acceptedQuantity: z.coerce.number().int().min(1).max(1000),
  condition: nonEmptyString.max(1000),
  serialNumbers: z.array(nonEmptyString.max(200)).max(1000).optional(),
});

export const importProcurementSchema = z.object({
  giverName: nonEmptyString.max(200),
  giverPosition: optionalString,
  giverTitle: optionalString,
  receiverName: nonEmptyString.max(200),
  receiverPosition: optionalString,
  receiverTitle: optionalString,
  supplier: nonEmptyString.max(300),
  supplierPhone: nonEmptyString.max(100),
  accessories: optionalString,
  warrantyMonths: z.coerce.number().int().min(0).max(240).optional(),
  warrantyUntil: dateOrDateTime.optional().or(z.literal('')),
  technicalCondition: nonEmptyString.max(1000),
  testResult: z.enum(['Đạt', 'Không đạt']),
  usageGuidanceConfirmed: z.boolean().optional(),
  guidanceConfirmed: z.boolean().optional(),
  receiverCommitmentConfirmed: z.boolean().optional(),
  commitmentConfirmed: z.boolean().optional(),
  acceptanceNote: nonEmptyString.max(3000),
  handoverDate: dateOrDateTime,
  handoverAttachment: nonEmptyString.max(2000),
  itemAcceptances: z.array(itemAcceptanceSchema).min(1).max(200),
}).superRefine((data, ctx) => {
  if (!data.giverPosition && !data.giverTitle) {
    ctx.addIssue({ code: 'custom', path: ['giverPosition'], message: 'Cần chức vụ bên giao.' });
  }
  if (!data.receiverPosition && !data.receiverTitle) {
    ctx.addIssue({ code: 'custom', path: ['receiverPosition'], message: 'Cần chức vụ bên nhận.' });
  }
  if (data.warrantyMonths === undefined && !data.warrantyUntil) {
    ctx.addIssue({ code: 'custom', path: ['warrantyMonths'], message: 'Cần thời hạn bảo hành.' });
  }
  if (!(data.usageGuidanceConfirmed ?? data.guidanceConfirmed)) {
    ctx.addIssue({ code: 'custom', path: ['usageGuidanceConfirmed'], message: 'Phải xác nhận đã hướng dẫn vận hành.' });
  }
  if (!(data.receiverCommitmentConfirmed ?? data.commitmentConfirmed)) {
    ctx.addIssue({ code: 'custom', path: ['receiverCommitmentConfirmed'], message: 'Phải xác nhận cam kết của đơn vị nhận.' });
  }
}).transform((data) => ({
  ...data,
  giverPosition: data.giverPosition || data.giverTitle,
  receiverPosition: data.receiverPosition || data.receiverTitle,
  usageGuidanceConfirmed: data.usageGuidanceConfirmed ?? data.guidanceConfirmed,
  receiverCommitmentConfirmed: data.receiverCommitmentConfirmed ?? data.commitmentConfirmed,
}));

export const createProcurementPlanSchema = z.object({
  title: nonEmptyString.max(500),
  period: nonEmptyString.max(100),
  planType: procurementTypeSchema.default('Đột xuất'),
  targetYear: targetYearSchema,
  sourceProcurements: z.array(mongoId).min(1).max(100),
  budgetSource: nonEmptyString.max(1000),
  reviewBasis: nonEmptyString.max(3000),
  note: optionalString,
});

export const updateProcurementPlanSchema = z.object({
  status: procurementPlanStatusSchema,
  rejectionReason: optionalString,
  lateReason: optionalString,
});

export const createProcurementNoticeSchema = z.object({
  targetYear: z.coerce.number().int().min(2020).max(2100),
  title: nonEmptyString.max(500),
  content: nonEmptyString.max(5000),
  attachment: nonEmptyString.max(2000),
});

export const editProcurementNoticeSchema = z.object({
  title: nonEmptyString.max(500).optional(),
  content: nonEmptyString.max(5000).optional(),
  attachment: nonEmptyString.max(2000).optional(),
}).refine((data) => Object.keys(data).length > 0, {
  message: 'Cần ít nhất một nội dung điều chỉnh.',
});

export const issueProcurementNoticeSchema = z.object({
  issueDate: z.string().datetime(),
  lateReason: optionalString,
});

export const extendProcurementNoticeSchema = z.object({
  type: z.enum(['REQUEST', 'PLAN']),
  deadline: z.string().datetime(),
  reason: nonEmptyString.max(3000),
  attachment: nonEmptyString.max(2000),
});

export const editProcurementPlanSchema = z.object({
  title: nonEmptyString.max(500).optional(),
  period: nonEmptyString.max(100).optional(),
  sourceProcurements: z.array(mongoId).min(1).max(100).optional(),
  budgetSource: nonEmptyString.max(1000).optional(),
  reviewBasis: nonEmptyString.max(3000).optional(),
  note: optionalString,
}).refine((data) => Object.keys(data).length > 0, {
  message: 'Cần ít nhất một nội dung điều chỉnh.',
});

const maintenanceItemSchema = z.object({
  equipmentId: mongoId,
  content: nonEmptyString.max(2000),
  scheduledDate: z.string().datetime(),
  manufacturerRecommendation: optionalString,
});

export const createMaintenancePlanSchema = z.object({
  title: nonEmptyString.max(500),
  period: nonEmptyString.max(100),
  planYear: z.coerce.number().int().min(2020).max(2100),
  estimatedBudget: z.coerce.number().min(0),
  budgetSource: nonEmptyString.max(1000),
  latePlanningReason: optionalString,
  items: z.array(maintenanceItemSchema).min(1).max(500),
});

export const updateMaintenancePlanSchema = z.object({
  status: maintenancePlanStatusSchema,
  rejectionReason: optionalString,
});

export const editMaintenancePlanSchema = z.object({
  title: nonEmptyString.max(500).optional(),
  period: nonEmptyString.max(100).optional(),
  planYear: z.coerce.number().int().min(2020).max(2100).optional(),
  estimatedBudget: z.coerce.number().min(0).optional(),
  budgetSource: nonEmptyString.max(1000).optional(),
  latePlanningReason: optionalString,
  items: z.array(maintenanceItemSchema).min(1).max(500).optional(),
}).refine((data) => Object.keys(data).length > 0, {
  message: 'Cần ít nhất một nội dung điều chỉnh.',
});

export const maintenanceNoticeSchema = z.object({
  noticeDate: z.string().datetime(),
  attachment: nonEmptyString.max(2000),
  note: optionalString,
});

export const maintenanceItemCompletionSchema = z.object({
  result: nonEmptyString.max(3000),
  performedBy: nonEmptyString.max(200),
  completedDate: dateOrDateTime,
  note: optionalString,
  acceptance: acceptanceSchema.extend({ testResult: z.literal('Đạt') }).optional(),
  inspection: z.object({
    testResult: z.enum(['Không đạt', 'Chưa thể chạy thử']),
    testedBy: nonEmptyString.max(200),
  }).optional(),
  requiresRepair: z.boolean().optional().default(false),
  repairIssue: z.string().trim().max(3000).optional(),
  repairRequestType: z.enum(['Sửa chữa', 'Thay thế linh kiện']).optional(),
}).superRefine((data, ctx) => {
  if (Boolean(data.acceptance) === Boolean(data.inspection)) {
    ctx.addIssue({ code: 'custom', path: ['inspection'], message: 'Chọn một kết quả: nghiệm thu đạt hoặc dừng bảo dưỡng và chuyển sửa chữa.' });
  }
  if ((data.inspection || data.requiresRepair) && !data.repairIssue) {
    ctx.addIssue({ code: 'custom', path: ['repairIssue'], message: 'Cần mô tả hư hỏng để lập BM.HCTH.05.04.' });
  }
});

const inventoryItemSchema = z.object({
  equipmentCode: nonEmptyString,
  equipmentName: nonEmptyString,
  department: nonEmptyString,
  actualStatus: z.enum(['Tốt', 'Đang sửa chữa', 'Kém phẩm chất']),
  condition: z.coerce.number().min(0).max(100).optional(),
  note: optionalString,
  recommendation: z.enum(['Không', 'Sửa chữa', 'Thanh lý']).default('Không'),
});

export const createInventoryAuditSchema = z.object({
  title: nonEmptyString.max(500),
  period: nonEmptyString.max(100),
  department: nonEmptyString.max(300).optional(),
  recountOf: mongoId.optional(),
  reviewedPreviousReports: z.boolean().optional(),
  items: z.array(inventoryItemSchema).min(1).max(1000).optional(),
}).refine((data) => data.department || data.items, {
  message: 'Cần chọn đơn vị kiểm kê.',
  path: ['department'],
});

export const updateInventoryAuditSchema = z.object({
  status: z.enum(['Đang kiểm kê', 'Hoàn tất']),
});

export const createDisposalRequestSchema = z.object({
  observationId: mongoId.optional(),
  inspectionFinding: nonEmptyString.max(3000).optional(),
  equipmentId: mongoId.optional(),
  equipmentCode: nonEmptyString.optional(),
  reason: nonEmptyString.max(3000),
  note: optionalString,
}).refine((data) => data.equipmentId || data.equipmentCode, {
  message: 'Cần chọn một tài sản có trong danh mục.',
  path: ['equipmentId'],
});

export const updateDisposalRequestSchema = z.object({
  decisionReference: nonEmptyString.max(300).optional(),
  execution: z.object({
    method: z.enum(['Bàn giao thu hồi', 'Tiêu hủy']), reference: nonEmptyString.max(300),
    recipient: nonEmptyString.max(300), performedOn: z.iso.date(),
  }).strict().optional(),
  status: z.enum(['TGĐ phê duyệt', 'Từ chối', 'Đã thanh lý']),
  note: optionalString,
  rejectionReason: z.string().trim().max(3000).optional().or(z.literal('')),
}).superRefine((data, ctx) => {
  if (data.status === 'Từ chối' && !data.rejectionReason) {
    ctx.addIssue({
      code: 'custom',
      path: ['rejectionReason'],
      message: 'Cần nhập lý do từ chối.',
    });
  }
});

export const loginSchema = z.object({
  username: nonEmptyString.max(100),
  password: passwordInput,
});

export const changePasswordSchema = z.object({
  currentPassword: passwordInput,
  newPassword: strongPasswordSchema,
});

const accessReasonSchema = nonEmptyString.max(500);
const expectedUserUpdate = z.iso.datetime({ offset: true }).optional();
export const deleteUserSchema = z.object({ accessReason: accessReasonSchema, expectedUpdatedAt: expectedUserUpdate });

export const createUserSchema = z.object({
  isNamedAccount: z.boolean().optional(),
  accessReason: accessReasonSchema,
  username: nonEmptyString.max(100),
  password: strongPasswordSchema,
  fullName: nonEmptyString.max(200),
  role: userRoleSchema.default('USER'),
  department: nonEmptyString.max(300),
  isActive: z.boolean().optional(),
  approvalDelegation: approvalDelegationSchema.optional(),
}).superRefine((data, ctx) => {
  if (data.role === 'DEPUTY_DIRECTOR' && !data.approvalDelegation) {
    ctx.addIssue({
      code: 'custom',
      path: ['approvalDelegation'],
      message: 'Tài khoản PTGĐ phải có hồ sơ ủy quyền rõ ràng (có thể để chưa kích hoạt).',
    });
  }
});

export const updateUserSchema = z.object({
  isNamedAccount: z.boolean().optional(),
  namedAccountPassword: strongPasswordSchema.optional(),
  accessReason: accessReasonSchema.optional(),
  expectedUpdatedAt: expectedUserUpdate,
  fullName: nonEmptyString.max(200).optional(),
  role: userRoleSchema.optional(),
  department: nonEmptyString.max(300).optional(),
  isActive: z.boolean().optional(),
  approvalDelegation: approvalDelegationSchema.optional(),
}).refine((data) => Object.keys(data).some(key => key !== 'accessReason' && key !== 'expectedUpdatedAt'), {
  message: 'Cần ít nhất một thông tin cập nhật',
});

export const resetUserPasswordSchema = z.object({
  password: strongPasswordSchema,
  expectedUpdatedAt: z.iso.datetime({ offset: true }).nullable(),
});
