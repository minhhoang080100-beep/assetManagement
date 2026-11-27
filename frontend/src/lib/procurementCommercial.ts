import type { Procurement, Quotation } from './types';

export const CONTRACT_THRESHOLD = 20_000_000;

function normalizeSupplier(value?: string) {
  return (value ?? '').trim().normalize('NFC').toLocaleLowerCase('vi-VN');
}

export function requiresProcurementContract(estimate: number, supplier?: string, quotations: Quotation[] = []) {
  const selected = normalizeSupplier(supplier);
  return estimate >= CONTRACT_THRESHOLD || (Boolean(selected) && quotations.some((quote) =>
    normalizeSupplier(quote.supplier) === selected && quote.price >= CONTRACT_THRESHOLD));
}

export function prepareCommercialSubmission(
  proc: Pick<Procurement, 'estimatedCost' | 'commercialRevision'>,
  form: { selectedSupplier: string; quotations: Quotation[]; contractNumber: string; contractAttachment: string },
) {
  const quotations = form.quotations.map((quote) => ({ ...quote, supplier: quote.supplier.trim() }))
    .filter((quote) => quote.supplier || quote.price > 0 || quote.attachment);
  const selectedSupplier = form.selectedSupplier.trim();
  const needsQuotes = proc.estimatedCost < CONTRACT_THRESHOLD;
  const needsContract = requiresProcurementContract(proc.estimatedCost, selectedSupplier, quotations);
  const errors: string[] = [];
  if (needsQuotes) {
    if (quotations.length < 3) errors.push('Cần ít nhất 03 báo giá hợp lệ.');
    if (quotations.some((quote) => !quote.supplier || !(quote.price > 0) || !quote.attachment)) {
      errors.push('Mỗi báo giá phải có nhà cung cấp, tổng giá và tệp đính kèm.');
    }
    const suppliers = new Set(quotations.map((quote) => normalizeSupplier(quote.supplier)));
    if (suppliers.size !== quotations.length) errors.push('Các báo giá phải từ các nhà cung cấp khác nhau.');
    if (new Set(quotations.map((quote) => quote.attachment)).size !== quotations.length) errors.push('Mỗi báo giá cần một tệp riêng.');
    if (!suppliers.has(normalizeSupplier(selectedSupplier))) errors.push('Nhà cung cấp được chọn phải nằm trong danh sách báo giá.');
  }
  if (!selectedSupplier) errors.push('Nhập nhà cung cấp được lựa chọn.');
  if (needsContract && (!form.contractNumber.trim() || !form.contractAttachment)) {
    errors.push('Dự toán hoặc tổng báo giá được chọn từ 20 triệu đồng cần cả số hợp đồng và tệp hợp đồng.');
  }
  const data = {
    expectedRevision: proc.commercialRevision ?? 0, selectedSupplier,
    ...(needsQuotes ? { quotations } : {}),
    ...(needsContract ? { contractNumber: form.contractNumber.trim(), contractAttachment: form.contractAttachment } : {}),
  };
  return { errors, data };
}

export function getCommercialStage(proc: Procurement) {
  if (!['TGĐ phê duyệt', 'Đang thực hiện', 'Hoàn tất'].includes(proc.status)) return undefined;
  if (!proc.commercialSubmittedAt) return 'collect';
  if (!requiresProcurementContract(proc.estimatedCost, proc.selectedSupplier, proc.quotations)) return 'ready';
  if (!proc.contractNumber?.trim() || !proc.contractAttachment?.trim()) return 'collect';
  if (proc.contractApprovedBy && proc.contractApprovedAt) return 'ready';
  if (proc.contractReturns?.some((entry) => entry.revision === proc.commercialRevision)) return 'returned';
  return 'pending';
}
