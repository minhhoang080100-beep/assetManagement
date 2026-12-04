import React from 'react';
import type { UnitConfirmation } from '../../lib/types';
import { ConfirmationSummary } from '../DepartmentConfirmation';
import { formatStoredDate, formatVietnameseDocumentDate } from '../../lib/storedDate';

interface Repair {
  departmentConfirmation?: UnitConfirmation;
  reqCode: string;
  department: string;
  equipmentCode: string;
  equipmentName: string;
  issue: string;
  requesterName?: string;
  requestType?: 'Sửa chữa' | 'Thay thế linh kiện';
  requestedDate?: string;
  hcthAssessment?: string;
  hcthAssessmentNote?: string;
  hcthProposal?: string;
  solution?: string;
  performedBy?: string;
  completedDate?: string;
  acceptance?: {
    testedBy: string;
    receiverName: string;
    technicalCondition: string;
    testResult: string;
    acceptanceNote: string;
    acceptanceDate: string;
  };
}

interface RepairPrintTemplateProps {
  selectedRepair: Repair | null;
  printRef: React.RefObject<HTMLDivElement | null>;
}

export default function RepairPrintTemplate({ selectedRepair, printRef }: RepairPrintTemplateProps) {
  if (!selectedRepair) {
    return (
      <div className="hidden">
        <div ref={printRef} className="p-10 text-black bg-white" style={{ fontFamily: "'Times New Roman', Times, serif" }}>
          <p className="border-2 border-red-700 p-6 text-center font-bold text-red-800">
            Không thể in phiếu: chưa chọn hồ sơ sửa chữa.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="hidden">
      <div ref={printRef} className="p-10 text-black bg-white" style={{ fontFamily: "'Times New Roman', Times, serif" }}>
        <div className="flex justify-between items-start border-b-2 border-black pb-4 mb-8">
          <div className="text-center font-bold">
            <p>CÔNG TY CỔ PHẦN CẢNG NGHỆ TĨNH</p>
            <p className="text-sm">SỐ: {selectedRepair.reqCode || '...../SC-HCTH'}</p>
          </div>
          <div className="text-center font-bold">
            <p>CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM</p>
            <p>Độc lập - Tự do - Hạnh phúc</p>
            <p className="italic text-sm font-normal mt-1">
              Nghệ An, {formatVietnameseDocumentDate(selectedRepair.requestedDate)}
            </p>
          </div>
        </div>
        <h1 className="text-xl font-bold text-center uppercase">Phiếu đề nghị sửa chữa thiết bị</h1>
        <p className="text-center mb-6">BM.HCTH.05.04</p>
        <div className="space-y-3 mb-8 leading-relaxed">
          <p><span className="font-bold">Kính gửi:</span> Tổng Giám đốc Công ty và Phòng Hành chính Tổng hợp</p>
          <p><span className="font-bold">Đơn vị yêu cầu:</span> {selectedRepair.department || '.................................'}</p>
          <p><span className="font-bold">Người đề nghị:</span> {selectedRepair.requesterName || '.................................'}</p>
          <p><span className="font-bold">Đề nghị của đơn vị:</span> {selectedRepair.requestType || '☐ Sửa chữa   ☐ Thay thế linh kiện'}</p>
          <p>
            <span className="font-bold">Mã thiết bị:</span> {selectedRepair.equipmentCode || '.............................'}
            <span className="font-bold ml-8">Tên thiết bị:</span> {selectedRepair.equipmentName || '.................................'}
          </p>
          <p><span className="font-bold">Mô tả sự cố:</span> {selectedRepair.issue || '...............................................................................'}</p>
          <p><span className="font-bold">Phòng HCTH thẩm định tình trạng:</span> {selectedRepair.hcthAssessment || '☐ Đúng thực tế  ☐ Khác'} {selectedRepair.hcthAssessmentNote || ''}</p>
          <p><span className="font-bold">Đề xuất hướng giải quyết:</span> {selectedRepair.hcthProposal || '...............................................................................'}</p>
          <ConfirmationSummary value={selectedRepair.departmentConfirmation} />
        </div>
        <div className="grid grid-cols-4 gap-2 mt-12 pb-20 text-center font-bold break-inside-avoid">
          {['TỔNG GIÁM ĐỐC', 'PHÒNG HCTH', 'TRƯỞNG PHÒNG/ĐƠN VỊ', 'NGƯỜI ĐỀ NGHỊ'].map((role) => (
            <div key={role}><p>{role}</p><p className="font-normal italic text-sm">(Ký, ghi rõ họ tên)</p></div>
          ))}
        </div>
        {selectedRepair.acceptance && (
          <div className="mt-10 border-t-2 border-black pt-6 break-before-page">
            <h2 className="text-lg font-bold text-center uppercase mb-5">Kết quả sửa chữa và nghiệm thu bàn giao</h2>
            <div className="space-y-2 leading-relaxed">
              <p><strong>Nội dung đã xử lý:</strong> {selectedRepair.solution}</p>
              <p><strong>Người/đơn vị thực hiện:</strong> {selectedRepair.performedBy}</p>
              <p><strong>Người kiểm tra/chạy thử:</strong> {selectedRepair.acceptance.testedBy}</p>
              <p><strong>Tình trạng kỹ thuật:</strong> {selectedRepair.acceptance.technicalCondition}</p>
              <p><strong>Kết quả chạy thử:</strong> {selectedRepair.acceptance.testResult}</p>
              <p><strong>Kết luận:</strong> {selectedRepair.acceptance.acceptanceNote}</p>
              <p><strong>Ngày nghiệm thu:</strong> {formatStoredDate(selectedRepair.acceptance.acceptanceDate)}</p>
            </div>
            <div className="grid grid-cols-2 gap-8 mt-12 text-center font-bold">
              <div><p>PHÒNG HCTH</p><p className="font-normal italic text-sm">(Ký, ghi rõ họ tên)</p></div>
              <div><p>NGƯỜI NHẬN THIẾT BỊ</p><p className="font-normal italic text-sm">{selectedRepair.acceptance.receiverName}</p></div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
