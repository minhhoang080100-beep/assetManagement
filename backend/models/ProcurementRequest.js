import mongoose from 'mongoose';
import { departmentConfirmationSchema } from './departmentConfirmationSchema.js';

const procurementItemSchema = new mongoose.Schema({
    name: { type: String, required: true, trim: true },
    unit: { type: String, trim: true, default: 'Cái' },
    quantity: { type: Number, required: true, min: 1 },
    specs: { type: String, trim: true },
    estimatedPrice: { type: Number, required: true, min: 0 }
});

const quotationSchema = new mongoose.Schema({
    supplier: { type: String, required: true, trim: true },
    price: { type: Number, required: true, min: 0 },
    // Route validation requires this on new reviews; optional here keeps legacy records readable.
    attachment: { type: String, trim: true },
    note: { type: String, trim: true }
}, { _id: false });

const itemAcceptanceSchema = new mongoose.Schema({
    itemId: { type: mongoose.Schema.Types.ObjectId, required: true },
    acceptedQuantity: { type: Number, required: true, min: 1 },
    condition: { type: String, required: true, trim: true },
    typeCode: { type: String, trim: true },
    serialNumbers: [{ type: String, trim: true }]
}, { _id: false });

const procurementRequestSchema = new mongoose.Schema({
    title: { type: String, required: true, trim: true },
    department: { type: String, required: true, trim: true, index: true },
    reason: { type: String, required: true, trim: true },
    estimatedCost: { type: Number, required: true, min: 0 },
    items: [procurementItemSchema],
    procurementType: { type: String, enum: ['Định kỳ', 'Đột xuất'], default: 'Đột xuất' },
    targetYear: { type: Number, min: 2020, max: 2100, index: true },
    submissionDeadline: { type: Date },
    procurementNoticeId: { type: mongoose.Schema.Types.ObjectId, ref: 'ProcurementNotice', index: true },
    status: { type: String, enum: ['Chờ duyệt', 'Đã lập kế hoạch', 'TGĐ phê duyệt', 'Từ chối', 'Đang thực hiện', 'Hoàn tất', 'Đã nhập kho'], default: 'Chờ duyệt' },
    requestedBy: { type: String, trim: true },
    departmentConfirmation: departmentConfirmationSchema,
    requesterName: { type: String, trim: true },
    requestedDate: { type: Date, default: Date.now },
    hcthOpinion: { type: String, trim: true },
    reviewedBy: { type: String, trim: true },
    reviewedDate: { type: Date },
    quotations: [quotationSchema],
    selectedSupplier: { type: String, trim: true },
    contractNumber: { type: String, trim: true },
    contractAttachment: { type: String, trim: true },
    commercialRevision: { type: Number, min: 0, default: 0 },
    commercialSubmittedBy: String,
    commercialSubmittedAt: Date,
    commercialRecordedDuringExecution: Boolean,
    executionStartedAt: Date,
    contractApprovedBy: String,
    contractApprovedAt: Date,
    contractRetentionUntil: Date,
    legacyCommercial: {
        selectedSupplier: String, contractNumber: String, contractAttachment: String,
        quotations: { type: [quotationSchema], default: undefined },
        preservedAt: Date,
    },
    contractReturns: [{
        _id: false,
        revision: Number, selectedSupplier: String, contractNumber: String, contractAttachment: String,
        quotations: { type: [quotationSchema], default: undefined },
        submittedBy: String, submittedAt: Date, reason: String, returnedBy: String, returnedAt: Date,
    }],
    requiresContract: { type: Boolean, default: false },
    procurementPlanId: { type: mongoose.Schema.Types.ObjectId, ref: 'ProcurementPlan', index: true },
    dueDate: { type: Date },
    approvedBy: { type: String, trim: true },
    approvedDate: { type: Date },
    rejectionReason: { type: String, trim: true },
    rejectedBy: { type: String, trim: true },
    rejectedDate: { type: Date },
    revisionCount: { type: Number, min: 0, default: 0 },
    lastResubmittedBy: { type: String, trim: true },
    lastResubmittedAt: { type: Date },
    attachment: { type: String, trim: true },
    handover: {
        giverName: { type: String, trim: true },
        giverPosition: { type: String, trim: true },
        receiverName: { type: String, trim: true },
        receiverPosition: { type: String, trim: true },
        supplier: { type: String, trim: true },
        supplierPhone: { type: String, trim: true },
        accessories: { type: String, trim: true },
        warrantyMonths: { type: Number, min: 0 },
        warrantyUntil: { type: Date },
        technicalCondition: { type: String, trim: true },
        testResult: { type: String, enum: ['Đạt', 'Không đạt'] },
        usageGuidanceConfirmed: { type: Boolean },
        receiverCommitmentConfirmed: { type: Boolean },
        acceptanceNote: { type: String, trim: true },
        handoverAttachment: { type: String, trim: true },
        // Legacy read field; new writes use handoverAttachment.
        attachment: { type: String, trim: true },
        itemAcceptances: [itemAcceptanceSchema],
        handoverDate: { type: Date },
        createdBy: { type: String, trim: true },
        createdAt: { type: Date }
    },
    importedEquipmentIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Equipment' }],
    lateSubmission: {
        reason: { type: String, trim: true },
        submittedBy: { type: String, trim: true },
        submittedAt: { type: Date },
        deadline: { type: Date },
    },
    retentionUntil: { type: Date },
    archivedAt: { type: Date, index: true },
    archivedBy: { type: String, trim: true },
    archiveReason: { type: String, trim: true }
}, { timestamps: true });

procurementRequestSchema.post('init', (doc) => {
    if (doc.handover?.attachment && !doc.handover?.handoverAttachment) {
        doc.handover.handoverAttachment = doc.handover.attachment;
    }
});

export default mongoose.model('ProcurementRequest', procurementRequestSchema);
