import React from 'react';
import type { Procurement, ProcurementHandover } from '../../lib/types';

interface Props {
  procurement: Procurement | null;
  handover: ProcurementHandover | null;
  printRef: React.RefObject<HTMLDivElement | null>;
}

const displayDate = (value?: string) => value ? new Date(value).toLocaleDateString('vi-VN') : '...../...../........';

export default function ProcurementHandoverPrintTemplate({ procurement, handover, printRef }: Props) {
  return (
    <div className="hidden">
      <div ref={printRef} className="p-10 text-black bg-white text-sm" style={{ fontFamily: "'Times New Roman', Times, serif" }}>
        <div className="flex justify-between items-start border-b-2 border-black pb-4 mb-6">
          <div className="text-center font-bold">
            <p>CÔNG TY CỔ PHẦN CẢNG NGHỆ TĨNH</p>
            <p>BM.HCTH.05.03</p>
          </div>
          <div className="text-center font-bold">
            <p>CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM</p>
            <p>Độc lập - Tự do - Hạnh phúc</p>
            <p className="font-normal italic mt-1">Nghệ An, ngày {displayDate(handover?.handoverDate)}</p>
          </div>
        </div>
        <h1 className="text-xl font-bold text-center uppercase">Biên bản nghiệm thu, bàn giao</h1>
        <h2 className="text-lg font-bold text-center uppercase mb-6">và cam kết sử dụng thiết bị</h2>

        <section className="space-y-1 mb-5">
          <p className="font-bold">I. THÀNH PHẦN THAM GIA</p>
          <p>Phòng HCTH (Bên giao): <strong>{handover?.giverName || '..............................'}</strong> — Chức vụ: {handover?.giverPosition || '....................'}</p>
          <p>Đơn vị sử dụng (Bên nhận): <strong>{handover?.receiverName || '..............................'}</strong> — Chức vụ: {handover?.receiverPosition || '....................'}</p>
        </section>

        <section className="space-y-2 mb-5">
          <p className="font-bold">II. NỘI DUNG NGHIỆM THU, BÀN GIAO</p>
          <table className="w-full border-collapse border border-black">
            <thead>
              <tr className="bg-gray-100">
                <th className="border border-black p-2 w-10">TT</th>
                <th className="border border-black p-2 text-left">Tên thiết bị / Đặc tính</th>
                <th className="border border-black p-2 w-16">SL</th>
                <th className="border border-black p-2 text-left">Tình trạng kỹ thuật</th>
                <th className="border border-black p-2 text-left">Số serial</th>
              </tr>
            </thead>
            <tbody>
              {(procurement?.items || []).map((item, index) => {
                const accepted = handover?.itemAcceptances?.find((entry) => entry.itemId === item._id) || handover?.itemAcceptances?.[index];
                return (
                  <tr key={item._id || index}>
                    <td className="border border-black p-2 text-center">{index + 1}</td>
                    <td className="border border-black p-2">{item.name}{item.specs ? ` — ${item.specs}` : ''}</td>
                    <td className="border border-black p-2 text-center">{accepted?.acceptedQuantity ?? item.quantity}</td>
                    <td className="border border-black p-2">{accepted?.condition || handover?.technicalCondition || ''}</td>
                    <td className="border border-black p-2">{accepted?.serialNumbers?.join(', ') || ''}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p><strong>Kết quả chạy thử:</strong> {handover?.testResult || '........'}.</p>
          <p><strong>Phụ kiện/tài liệu kèm theo:</strong> {handover?.accessories || 'Không'}</p>
        </section>

        <section className="space-y-1 mb-5">
          <p className="font-bold">III. THÔNG TIN BẢO HÀNH</p>
          <p>Nhà cung cấp/đơn vị sửa chữa: {handover?.supplier || '........................'} — SĐT: {handover?.supplierPhone || '....................'}</p>
          <p>Thời hạn bảo hành: {handover?.warrantyMonths ? `${handover.warrantyMonths} tháng` : '........'}; đến ngày: {displayDate(handover?.warrantyUntil)}</p>
        </section>

        <section className="space-y-1 mb-8">
          <p className="font-bold">IV. XÁC NHẬN VÀ CAM KẾT</p>
          <p>{handover?.acceptanceNote}</p>
          <p>Bên nhận xác nhận đã nhận đủ thiết bị, được hướng dẫn vận hành; cam kết sử dụng đúng mục đích, không tự ý tháo dỡ/sửa chữa và chịu trách nhiệm bảo quản theo quy định.</p>
        </section>

        <div className="grid grid-cols-2 gap-12 text-center font-bold">
          <div><p>PHÒNG HCTH (BÊN GIAO)</p><p className="font-normal italic">(Ký, ghi rõ họ tên)</p></div>
          <div><p>ĐƠN VỊ SỬ DỤNG (BÊN NHẬN)</p><p className="font-normal italic">(Ký, ghi rõ họ tên)</p></div>
        </div>
      </div>
    </div>
  );
}
