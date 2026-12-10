import type { Workbook } from 'exceljs';
import { viMoment } from './campaignReconciliation';

interface SignedCampaign {
  title: string; period: string; openedAt: string; closedAt?: string; closedBy?: string;
  scope?: 'company' | 'selected';
  coverage?: {
    roomListReference?: string;
    departments: string[];
    locations: { id: string; label: string }[];
    exclusions: { kind: 'department' | 'location'; key: string; reason: string }[];
  };
  rooms: { department: string; location: string; reportId: string; visitedAt?: string; visitedBy?: string }[];
  followups?: { department: string; subject: string; owner: string; dueDate: string;
    resolution?: string; resolvedAt?: string; resolvedBy?: string }[];
}

export function appendCampaignCloseSheet(workbook: Workbook, campaign: SignedCampaign) {
  const sheet = workbook.addWorksheet('Chốt kỳ');
  sheet.columns = [40, 64, 35, 25, 36].map(width => ({ width }));
  sheet.views = [{ state: 'frozen', ySplit: 2 }];
  function header(values: string[]) {
    const row = sheet.addRow(values);
    row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF214764' } };
    row.alignment = { vertical: 'middle', wrapText: true };
    row.height = 25;
  }

  const { rooms, coverage, followups = [] } = campaign;
  header(['Kỳ kiểm kê', campaign.period, campaign.title]);
  const company = campaign.scope === 'company' && coverage;
  const scopeLabel = company ? (coverage.exclusions.length ? 'Toàn Công ty, có loại trừ' : 'Toàn Công ty')
    : 'Theo các đơn vị và vị trí đã chọn';
  sheet.addRow(['Phạm vi chốt', scopeLabel]);
  sheet.addRow(['Lấy danh mục lúc', viMoment(campaign.openedAt)]);
  sheet.addRow(['HCTH chốt', campaign.closedBy, viMoment(campaign.closedAt)]);
  sheet.addRow(['Số đơn vị đã kiểm', new Set(rooms.map(r => r.department)).size, 'Số vị trí đã kiểm', rooms.length]);
  if (company) {
    sheet.addRow(['Số đơn vị trong danh mục đầu kỳ', company.departments.length,
      'Số vị trí đã đăng ký đầu kỳ', company.locations.length]);
    if (company.roomListReference) sheet.addRow(['Căn cứ danh sách phòng, kho thực kiểm', company.roomListReference]);
    if (company.exclusions.length) {
      sheet.addRow([]);
      header(['Loại trừ khỏi kỳ', 'Tên đơn vị hoặc vị trí', 'Lý do HCTH ghi nhận']);
      const locations = new Map(company.locations.map(place => [place.id, place.label]));
      for (const exclusion of company.exclusions) {
        sheet.addRow([exclusion.kind === 'department' ? 'Đơn vị' : 'Vị trí',
          exclusion.kind === 'location' ? locations.get(exclusion.key) ?? exclusion.key : exclusion.key, exclusion.reason]);
      }
    }
  }
  sheet.addRow([]);
  header(['Đơn vị phụ trách', 'Vị trí thực kiểm', 'Mã biên bản', 'Đã đi kiểm lúc', 'Người xác nhận']);
  for (const room of rooms) sheet.addRow([room.department, room.location, room.reportId, viMoment(room.visitedAt), room.visitedBy]);
  sheet.addRow([]);
  header(['Đơn vị', 'Chênh lệch tại thời điểm chốt', 'Đầu mối', 'Hạn xử lý']);
  for (const followup of followups) sheet.addRow([followup.department, followup.subject, followup.owner, followup.dueDate]);
  const resolved = followups.filter(item => item.resolvedAt);
  if (resolved.length) {
    sheet.addRow([]);
    header(['Đơn vị', 'Việc đã xử lý sau chốt', 'Kết quả và căn cứ', 'Thời điểm xử lý', 'Người xử lý']);
    for (const item of resolved) sheet.addRow([item.department, item.subject, item.resolution, viMoment(item.resolvedAt), item.resolvedBy]);
  }
  sheet.eachRow(row => { if (!row.height) row.alignment = { vertical: 'top', wrapText: true }; });
  sheet.pageSetup = { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
}
