import type { Workbook } from 'exceljs';

export interface CountPoint {
  key: string; location: string; department: string; reportId: string; name: string; specs?: string; raw: number;
  recordedAt: string; countedAt: string; delta: number;
}
export interface TimeAdjustment {
  _id: string; caseKey: string; reference: string; line: string; source: CountPoint; destination: CountPoint;
  movedAt: string; arrivedAt?: string; inTransitAtCutoff?: number; quantity: number; evidence: string; recordedBy: string; recordedAt: string;
  voidedAt?: string; voidedBy?: string; voidReason?: string;
}
export interface Reconciliation {
  cutoff: string; revision: number; allSigned: boolean; options: CountPoint[]; entries: TimeAdjustment[];
  late: { equipmentCode: string; reference: string; fromDepartment: string; toDepartment: string; effectiveOn: string; receivedAt: string; actor: string }[];
  totals: { key: string; location: string; name: string; specs?: string; raw: number; delta: number; atCutoff: number }[];
  cases: { key: string; description: string; review?: { actor: string; outcome: string; evidence: string; at: string } }[];
}
export const reconciliationUrl = (id: string) => '/api/inventory/campaigns/' + encodeURIComponent(id) + '/reconciliation';
export const viMoment = (value?: string) => value ? new Date(value).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }) : '';

export async function appendReconciliation(workbook: Workbook, id: string) {
  const { default: api } = await import('./api');
  const data = await api.get<Reconciliation>(reconciliationUrl(id));
  addReconciliationWorksheet(workbook, data);
}

export function addReconciliationWorksheet(workbook: Workbook, data: Reconciliation) {
  const sheet = workbook.addWorksheet('Đối chiếu biến động');
  sheet.columns = [42, 35, 28, 24, 24, 24, 24, 45, 30, 40].map(width => ({ width }));
  sheet.addRows([
    ['Mốc danh mục', viMoment(data.cutoff)], ['Các bảng CL giữ số thực đếm được ký tại từng phòng.'],
    ['Số quy về mốc chỉ bao gồm các dòng có chứng từ điều chỉnh.'],
    [], ['Biến động', 'Kết luận của HCTH', 'Người xác nhận', 'Thời điểm', 'Căn cứ kết luận'],
    ...data.cases.map(c => [c.description, c.review ? (c.review.outcome === 'adjusted' ? 'Đã đối chiếu bằng điều chỉnh' : 'Không ảnh hưởng số tại mốc') : 'Chờ đối chiếu', c.review?.actor, viMoment(c.review?.at), c.review?.evidence]),
    [], ['Vị trí', 'Tên sản phẩm', 'Quy cách', 'Số đã ký tại phòng', 'Điều chỉnh', 'Số theo chứng từ tại mốc'],
    ...data.totals.map(row => [row.location, row.name, row.specs, row.raw, row.delta, row.atCutoff]),
    [], ['Chứng từ / dòng', 'Tên sản phẩm', 'Giờ giao / nhận thực tế', 'Số giao', 'Bên giao / giờ đếm', 'Bên nhận / giờ đếm', 'Người ghi', 'Căn cứ', 'Tình trạng', 'Mã biên bản giao / nhận', 'Đang vận chuyển tại mốc'],
    ...data.entries.map(entry => [entry.reference + ' / ' + entry.line, entry.source.name, viMoment(entry.movedAt) + ' / ' + viMoment(entry.arrivedAt || entry.movedAt), entry.quantity,
      entry.source.location + ' · ' + viMoment(entry.source.countedAt), entry.destination.location + ' · ' + viMoment(entry.destination.countedAt),
      entry.recordedBy, entry.evidence, entry.voidedAt ? 'Đã hủy · ' + entry.voidedBy + ' · ' + entry.voidReason : 'Áp dụng',
      entry.source.reportId + ' / ' + entry.destination.reportId, entry.inTransitAtCutoff ?? 0]),
    [], ['Chứng từ đến sau khi chốt', 'Mã tài sản', 'Đơn vị giao', 'Đơn vị nhận', 'Ngày hiệu lực', 'Xác nhận lúc', 'Người nhận'],
    ...data.late.map(row => [row.reference, row.equipmentCode, row.fromDepartment, row.toDepartment, row.effectiveOn, viMoment(row.receivedAt), row.actor]),
  ]);
}
