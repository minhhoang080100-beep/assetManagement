export const CONTRACT_THRESHOLD = 20_000_000;

export function normalizeSupplier(value) {
  return String(value || '').trim().normalize('NFC').toLocaleLowerCase('vi-VN');
}

export function requiresProcurementContract(procurement, documents = procurement) {
  if (procurement.estimatedCost >= CONTRACT_THRESHOLD) return true;
  const selected = normalizeSupplier(documents.selectedSupplier);
  return Boolean(selected) && (documents.quotations || []).some((quote) =>
    normalizeSupplier(quote.supplier) === selected && quote.price >= CONTRACT_THRESHOLD);
}

export function missingProcurementContract(procurement, documents = procurement) {
  return requiresProcurementContract(procurement, documents)
    && (typeof documents.contractNumber !== 'string' || !documents.contractNumber.trim()
      || typeof documents.contractAttachment !== 'string' || !documents.contractAttachment.trim());
}

export const CONTRACT_REQUIRED_MESSAGE = 'Dự toán hoặc tổng báo giá được chọn từ 20 triệu đồng cần cả số hợp đồng và tệp hợp đồng.';
