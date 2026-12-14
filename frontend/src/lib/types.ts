export type UserRole = 'ADMIN' | 'HCTH' | 'MANAGER' | 'USER' | 'DIRECTOR' | 'DEPUTY_DIRECTOR';
export type ApprovalScope = 'PROCUREMENT' | 'REPAIR' | 'MAINTENANCE' | 'DISPOSAL';

export interface ApprovalDelegation {
  isActive: boolean;
  reference?: string;
  validFrom?: string;
  validUntil?: string;
  scopes: ApprovalScope[];
}
export type ProcurementType = 'Định kỳ' | 'Đột xuất';

export interface AuthUser {
  isNamedAccount?: boolean;
  username: string;
  fullName: string;
  role: UserRole;
  department: string;
  approvalDelegation?: ApprovalDelegation;
}

export interface UserAccount {
  isNamedAccount?: boolean;
  _id: string;
  username: string;
  fullName: string;
  role: UserRole;
  department: string;
  approvalDelegation?: ApprovalDelegation;
  isActive?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface UploadResponse {
  url: string;
}

export interface AssetLocation {
  id: string;
  label: string;
  site: string;
  building?: string;
  floor?: string;
  room: string;
  active: boolean;
  effectiveOn: string;
  revision: number;
}

export interface EquipmentHistoryEvent {
  _id?: string;
  sourceId?: string;
  date: string;
  type: 'Bảo dưỡng' | 'Sửa chữa' | 'Thay thế linh kiện' | 'Nghiệm thu mới' | 'Nhập kho' | 'Kiểm kê' | 'Thanh lý';
  description: string;
}

export interface Equipment {
  verifiedCondition?: {
    qualityGrade?: 'Còn tốt' | 'Kém phẩm chất' | 'Mất phẩm chất' | 'Chưa đánh giá';
    operatingCondition?: 'Hoạt động bình thường' | 'Hoạt động hạn chế' | 'Không sử dụng được' | 'Chưa kiểm tra được';
  };
  inventoryCondition?: {
    period: number;
    percent: number | null;
    source: 'manual' | 'recorded' | 'estimated' | 'omitted' | 'unresolved';
    previousPercent?: number | null;
    basis?: 'purchased' | 'individual' | 'group' | 'unresolved' | null;
  } | null;
  archivedAt?: string;
  disposalReceipt?: Pick<DisposalRequest, 'decisionReference' | 'approvedDate' | 'completedDate' | 'execution' | 'writeOff'>;
  assetProfile?: {
    typeCode?: string;
    revision?: number;
    values?: Record<string, string | null>;
    tagStatus?: 'UNTAGGED' | 'PRINTED' | 'VERIFIED' | 'REPRINT';
    photos?: string[];
    changes?: Array<{
      username: string;
      reportedBy?: string;
      reportedByName?: string;
      reportedDepartment?: string;
      equipmentDepartment?: string;
      observedOn: string;
      recordedAt: string;
      source: string;
      assessment: 'REPORTED' | 'VERIFIED';
      fields: Array<{ key: string; before: string; after: string }>;
    }>;
  };
  _id?: string;
  id?: string;
  code: string;
  legacyCode?: string;
  importedCode?: string;
  name: string;
  specs?: string;
  custodianName?: string;
  accessories?: string;
  supplier?: string;
  warrantyUntil?: string;
  department: string;
  status: 'Tốt' | 'Đang sửa chữa' | 'Kém phẩm chất' | 'Thanh lý' | null;
  condition?: number | null;
  purchaseYear?: number | null;
  price?: number | null;
  images?: string[];
  history?: EquipmentHistoryEvent[];
  createdAt?: string;
  updatedAt?: string;
}

export interface UnitConfirmation {
  username: string;
  fullName?: string;
  department: string;
  confirmedAt: string;
  comment: string;
  revision: number;
}

export interface Repair {
  _id: string;
  assignedTo?: string;
  sourceAssessment?: { assessmentId?: string; reportedDepartment?: string; observedOn?: string; photos?: string[] };
  archivedAt?: string;
  departmentConfirmation?: UnitConfirmation;
  reqCode: string;
  equipmentCode: string;
  equipmentName: string;
  equipmentId?: string;
  department: string;
  issue: string;
  requestType: 'Sửa chữa' | 'Thay thế linh kiện';
  status: 'Chờ duyệt' | 'Đã tiếp nhận' | 'TGĐ phê duyệt' | 'Từ chối' | 'Đang sửa chữa' | 'Đã hoàn thành';
  requestedDate: string;
  requestedBy: string;
  requesterName?: string;
  hcthAssessment?: 'Đúng thực tế' | 'Khác';
  hcthAssessmentNote?: string;
  hcthProposal?: string;
  assessedBy?: string;
  assessedDate?: string;
  rejectionReason?: string;
  rejectedBy?: string;
  rejectedDate?: string;
  dueDate?: string;
  solution?: string;
  cost?: number;
  performedBy?: string;
  completedDate?: string;
  attachment?: string;
  acceptance?: RepairAcceptance;
}

export interface RepairAcceptance {
  testedBy: string;
  receiverName: string;
  technicalCondition: string;
  testResult: 'Đạt';
  acceptanceNote: string;
  acceptanceDate: string;
  attachment: string;
}

export interface ProcurementItem {
  _id?: string;
  name: string;
  unit?: string;
  quantity: number;
  specs?: string;
  estimatedPrice: number;
}

export interface ProcurementHandover {
  giverName?: string;
  giverPosition?: string;
  receiverName?: string;
  receiverPosition?: string;
  supplier?: string;
  supplierPhone?: string;
  technicalCondition?: string;
  testResult?: 'Đạt';
  accessories?: string;
  warrantyMonths?: number;
  warrantyUntil?: string;
  usageGuidanceConfirmed?: boolean;
  receiverCommitmentConfirmed?: boolean;
  acceptanceNote?: string;
  handoverDate?: string;
  handoverAttachment?: string;
  itemAcceptances?: ProcurementItemAcceptance[];
  createdBy?: string;
  createdAt?: string;
}

export interface ProcurementItemAcceptance {
  itemId: string;
  typeCode?: string;
  acceptedQuantity: number;
  condition: string;
  serialNumbers?: string[];
}

export interface Procurement {
  _id: string;
  departmentConfirmation?: UnitConfirmation;
  title: string;
  department: string;
  reason: string;
  estimatedCost: number;
  items: ProcurementItem[];
  procurementType?: ProcurementType;
  targetYear?: number;
  submissionDeadline?: string;
  status: 'Chờ duyệt' | 'Đã lập kế hoạch' | 'TGĐ phê duyệt' | 'Từ chối' | 'Đang thực hiện' | 'Hoàn tất' | 'Đã nhập kho';
  requestedDate: string;
  requestedBy?: string;
  requesterName?: string;
  hcthOpinion?: string;
  reviewedBy?: string;
  reviewedDate?: string;
  quotations?: Quotation[];
  selectedSupplier?: string;
  contractNumber?: string;
  contractAttachment?: string;
  commercialRevision?: number;
  commercialSubmittedAt?: string;
  commercialSubmittedBy?: string;
  commercialRecordedDuringExecution?: boolean;
  executionStartedAt?: string;
  contractApprovedBy?: string;
  contractApprovedAt?: string;
  contractRetentionUntil?: string;
  legacyCommercial?: { selectedSupplier?: string; contractNumber?: string; contractAttachment?: string; quotations?: Quotation[]; preservedAt?: string };
  contractReturns?: Array<{
    revision: number; selectedSupplier: string; contractNumber: string; contractAttachment: string;
    quotations?: Quotation[];
    submittedBy: string; submittedAt: string; returnedBy: string; returnedAt: string; reason: string;
  }>;
  requiresContract?: boolean;
  dueDate?: string;
  approvedBy?: string;
  approvedDate?: string;
  rejectionReason?: string;
  rejectedBy?: string;
  rejectedDate?: string;
  revisionCount?: number;
  lastResubmittedBy?: string;
  lastResubmittedAt?: string;
  attachment?: string;
  handover?: ProcurementHandover;
  procurementPlanId?: string;
  lateSubmission?: LateSubmission;
}

export interface Quotation {
  supplier: string;
  price: number;
  attachment?: string;
  note?: string;
}

export interface ProcurementPlan {
  _id: string;
  title: string;
  period: string;
  planType?: ProcurementType;
  targetYear?: number;
  planningDeadline?: string;
  createdBy?: string;
  sourceProcurements: string[];
  items: Array<{
    sourceProcurementId?: string;
    name: string;
    unit?: string;
    quantity: number;
    specs?: string;
    department: string;
    estimatedPrice: number;
  }>;
  totalEstimatedCost: number;
  note?: string;
  budgetSource?: string;
  reviewBasis?: string;
  dueDate?: string;
  status: 'Đang lập' | 'Chờ duyệt' | 'TGĐ phê duyệt' | 'Từ chối';
  approvedBy?: string;
  approvedDate?: string;
  rejectionReason?: string;
  rejectedBy?: string;
  rejectedDate?: string;
  rejectionHistory?: Array<{
    reason: string;
    rejectedBy: string;
    rejectedDate: string;
  }>;
  lateSubmission?: LateSubmission;
  createdAt: string;
}

export interface LateSubmission {
  reason: string;
  submittedBy: string;
  submittedAt: string;
  deadline: string;
}

export interface ProcurementDeadlineExtension {
  deadline: string;
  reason: string;
  attachment: string;
}

export interface ProcurementNotice {
  _id: string;
  targetYear: number;
  title: string;
  content: string;
  attachment: string;
  status: 'Nháp' | 'Đã ban hành';
  noticeDeadline: string;
  requestDeadline: string;
  planDeadline: string;
  documentIssueDate?: string;
  issuedAt?: string;
  issuedBy?: string;
  lateReason?: string;
  requestExtension?: ProcurementDeadlineExtension;
  planExtension?: ProcurementDeadlineExtension;
  archivedAt?: string;
}

export interface MaintenanceItem {
  _id?: string;
  equipmentId?: string;
  equipmentCode: string;
  equipmentName: string;
  department?: string;
  content: string;
  scheduledDate?: string;
  status?: 'Chưa thực hiện' | 'Đã thực hiện' | 'Đã chuyển sửa chữa';
  result?: string;
  performedBy?: string;
  note?: string;
  manufacturerRecommendation?: string;
  completedDate?: string;
  inspection?: { testResult: 'Không đạt' | 'Chưa thể chạy thử'; testedBy: string };
  acceptance?: RepairAcceptance;
  requiresRepair?: boolean;
  repairRequestId?: string;
  repairRequestCode?: string;
  repairIssue?: string;
  repairRequestType?: 'Sửa chữa' | 'Thay thế linh kiện';
}

export interface MaintenancePlan {
  _id: string;
  title: string;
  period: string;
  department: string;
  createdBy: string;
  items: MaintenanceItem[];
  planYear?: number;
  estimatedBudget?: number;
  budgetSource?: string;
  latePlanningReason?: string;
  noticeDate?: string;
  noticeAttachment?: string;
  noticeNote?: string;
  notification?: {
    noticeDate: string;
    attachment: string;
    note?: string;
    notifiedBy?: string;
  };
  rejectionReason?: string;
  rejectedBy?: string;
  rejectedDate?: string;
  rejectionHistory?: Array<{
    reason: string;
    rejectedBy: string;
    rejectedDate: string;
  }>;
  approvedBy?: string;
  approvedDate?: string;
  dueDate?: string;
  status: 'Đang lập' | 'Chờ duyệt' | 'TGĐ phê duyệt' | 'Từ chối' | 'Đã thực hiện' | 'Kết thúc có chuyển sửa chữa';
  createdAt: string;
}

export interface AuditLog {
  _id: string;
  action: string;
  entity: string;
  entityId?: string;
  user: string;
  details?: string;
  createdAt: string;
}

export interface InventoryArchive {
  _id: string;
  completedDate?: string;
  retentionUntil?: string;
  accountingDestinations?: string[];
  custody?: {
    signedReference: string;
    hcthLocation: string;
    accountingDepartment: string;
    sentBy: string;
    sentAt: string;
    receivedBy?: string;
    receivedAt?: string;
    accountingLocation?: string;
  };
}

export interface InventoryQuantityDefinition {
  reference: string;
  name: string;
  unit?: string;
  bookQuantity: number | null;
  mode: 'coded' | 'bulk';
  equipmentCodes: string[];
  extraIds: string[];
}

export interface InventoryQuantityLine extends InventoryQuantityDefinition {
  _id: string;
  countedQuantity?: number | null;
  confirmed: boolean;
  countReady: boolean;
  unitConflict?: boolean;
  inspectorName?: string;
  note?: string;
  actualQuantity: number | null;
  surplus: number | null;
  shortage: number | null;
  checkedBy?: string;
  checkedByName?: string;
  checkedAt?: string;
}

export interface InventoryProductCount {
  actualQuantity: number;
  unit?: string;
  inspectorName?: string;
  checkedBy?: string;
  checkedByName?: string;
  checkedAt?: string;
  note?: string;
}

export interface InventoryProductGroup {
  countPolicy?: 'individual' | 'group';
  locationCounts?: (InventoryProductCount & { location: string })[];
  key: string;
  name: string;
  department: string;
  specs?: string;
  equipmentCodes: string[];
  individualFound: number;
  individualMissing: number;
  ledgerReference?: string;
  count?: InventoryProductCount;
}

export interface InventoryAudit extends InventoryArchive {
  fieldWorkflow?: boolean;
  fieldLocations?: string[];
  roomVisits?: { checkedBy: string; checkedAt: string; location: string }[];
  campaignId?: string;
  fieldObservations?: InventoryFieldObservation[];
  inventoryMode?: 'quantity';
  _id: string;
  title: string;
  period: string;
  department?: string;
  createdBy?: string;
  items: InventoryItem[];
  extras?: InventoryExtra[];
  quantityLines?: InventoryQuantityLine[];
  productGroups?: InventoryProductGroup[];
  missingInspectors?: { kind: 'item' | 'extra' | 'group' | 'ledger'; key: string; label: string }[];
  inventoryVersion?: number;
  canRecord?: boolean;
  counters?: InventoryCounter[];
  creationScope?: 'department' | 'selection';
  recountOf?: string;
  status: 'Đang kiểm kê' | 'Hoàn tất';
  revision?: number;
  completedDate?: string;
  completedBy?: string;
  createdAt: string;
}

export interface InventoryCounter {
  userId: string;
  identityVersion?: number;
  username: string;
  fullName: string;
  department: string;
}

export type InventoryCounterCandidate = Pick<UserAccount, '_id' | 'username' | 'fullName' | 'department'> & { identityVersion: number };

export type InventoryPresence = 'unchecked' | 'found' | 'missing';
export type InventoryActualStatus = Exclude<Equipment['status'], 'Thanh lý' | null>;

export interface InventoryItem {
  countPolicy?: 'individual' | 'group';
  serial?: string;
  observedLocation?: string;
  observedDepartment?: string;
  identificationMethod?: 'tag' | 'evidence' | 'reconciled' | 'missing';
  identityEvidence?: string;
  equipmentId?: string;
  equipmentCode: string;
  currentCode?: string;
  legacyCode?: string;
  importedCode?: string;
  equipmentName: string;
  specs?: string;
  department: string;
  bookStatus?: Equipment['status'];
  bookCondition?: number;
  presence?: InventoryPresence;
  actualStatus?: InventoryActualStatus;
  condition?: number;
  note?: string;
  recommendation?: 'Không' | 'Sửa chữa' | 'Thanh lý';
  inspectorName?: string;
  checkedBy?: string;
  checkedByName?: string;
  checkedAt?: string;
  reconciliationNote?: string;
}

export interface InventoryFieldObservation {
  _id: string;
  equipmentName: string;
  location: string;
  tag?: string;
  serial?: string;
  evidence: string;
  photo?: string;
  status: 'pending' | 'matched' | 'extra' | 'excluded';
  checkedBy: string;
  checkedByName?: string;
  checkedAt: string;
  resolutionNote?: string;
  targetCode?: string;
  targetDepartment?: string;
  targetName?: string;
  verifiedSerial?: string;
  targetReport?: string;
  tagCorrection?: { observedTag: string; verifiedCode: string; evidence: string; verifiedBy: string; verifiedAt: string };
  extraId?: string;
  resolvedBy?: string;
}

export interface InventoryExtra {
  _id: string;
  equipmentName: string;
  equipmentCode?: string;
  actualQuantity?: number;
  unit?: string;
  note: string;
  inspectorName?: string;
  checkedBy: string;
  checkedByName?: string;
  checkedAt: string;
}

export interface DisposalRequest extends InventoryArchive {
  observationId?: string;
  inspection?: { finding?: string; technicalOpinion?: string; inspectedBy?: string; inspectedAt?: string };
  decisionReference?: string;
  execution?: { method?: 'Bàn giao thu hồi' | 'Tiêu hủy'; reference?: string; recipient?: string; performedOn?: string };
  writeOff?: { reference?: string; effectiveOn?: string; recordedBy?: string; recordedAt?: string };
  _id: string;
  equipmentId?: string;
  equipmentCode: string;
  equipmentName: string;
  department: string;
  reason: string;
  requestedBy?: string;
  requestedDate: string;
  status: 'Chờ duyệt' | 'TGĐ phê duyệt' | 'Từ chối' | 'Đã thanh lý';
  approvedBy?: string;
  approvedDate?: string;
  rejectionReason?: string;
  rejectedBy?: string;
  rejectedDate?: string;
  completedBy?: string;
  completedDate?: string;
  note?: string;
}

export interface NotificationItem {
  id: number;
  title: string;
  desc: string;
  link: string;
}
