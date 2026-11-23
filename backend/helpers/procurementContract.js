export const CONTRACT_THRESHOLD = 20_000_000;

export function missingProcurementContract(procurement, documents = procurement) {
  return procurement.estimatedCost >= CONTRACT_THRESHOLD
    && (typeof documents.contractNumber !== 'string' || !documents.contractNumber.trim()
      || typeof documents.contractAttachment !== 'string' || !documents.contractAttachment.trim());
}

export const CONTRACT_REQUIRED_MESSAGE = 'Phiếu từ 20 triệu trở lên cần cả số hợp đồng và tệp hợp đồng.';
