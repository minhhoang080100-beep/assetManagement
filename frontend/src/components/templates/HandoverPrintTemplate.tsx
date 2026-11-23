import React from 'react';

interface HandoverPrintTemplateProps {
  equipment: {
    code: string;
    name: string;
  };
  printRef: React.RefObject<HTMLDivElement | null>;
}

/**
 * Legacy guard only.
 *
 * A valid handover document needs its own saved handover record (date, giver,
 * receiver and acceptance details). Equipment data alone is not sufficient,
 * so this component deliberately refuses to generate the former blank form.
 */
export default function HandoverPrintTemplate({ equipment, printRef }: HandoverPrintTemplateProps) {
  return (
    <div className="hidden">
      <div ref={printRef} className="p-10 text-black bg-white" style={{ fontFamily: "'Times New Roman', Times, serif" }}>
        <div className="border-2 border-red-700 p-6 text-center text-red-900">
          <p className="text-lg font-bold uppercase">Chưa có hồ sơ bàn giao</p>
          <p className="mt-3">
            Không thể lập biên bản cho {equipment.name} ({equipment.code}) chỉ từ thông tin thiết bị.
          </p>
          <p className="mt-2 font-semibold">
            Hãy tạo và lưu hồ sơ bàn giao có ngày, bên giao, bên nhận và kết quả nghiệm thu trước khi in.
          </p>
        </div>
      </div>
    </div>
  );
}
