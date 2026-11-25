import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useReactToPrint } from 'react-to-print';
import { Download, Printer } from 'lucide-react';
import toast from 'react-hot-toast';
import type { InventoryAudit } from '../lib/types';
import { formatStoredDate } from '../lib/storedDate';
import { inventoryReport, inventoryReportFilename, inventoryWorkbook } from '../lib/inventoryReport';
import { assertPageSession } from '../lib/pageSession';

const pageStyle = `
  @page { size: A4 landscape; margin: 12mm; }
  .inventory-paper { font: 11pt "Times New Roman", serif; color:#111; background:white; }
  .inventory-paper h1 { text-align:center; font-size:17pt; font-weight:bold; margin:3mm 0; }
  .inventory-paper p { margin:1.5mm 0; }
  .inventory-paper table { width:100%; margin:4mm 0; border-collapse:collapse; table-layout:fixed; font-size:10pt; }
  .inventory-paper th, .inventory-paper td { border:1px solid #555; padding:1.5mm; text-align:left; vertical-align:top; overflow-wrap:anywhere; white-space:pre-line; }
  .inventory-paper thead { display:table-header-group; }
  .inventory-paper tr { break-inside:avoid; }
  .inventory-paper footer { display:flex; justify-content:space-around; text-align:center; margin-top:5mm; min-height:24mm; break-inside:avoid; }
`;

function Paper({ audit }: { audit: InventoryAudit }) {
  const { rows, closed, kind, summary } = inventoryReport(audit);
  const condition = (status: string, percent: number | null) =>
    [status, percent == null ? '' : `${percent}%`].filter(Boolean).join(' · ');
  return <article className="inventory-paper" lang="vi">
    <p>CÔNG TY CỔ PHẦN CẢNG NGHỆ TĨNH</p>
    <h1>{kind.toLocaleUpperCase('vi-VN')}</h1>
    <p><b>{audit.title}</b></p>
    <p>Đơn vị: {audit.department || '—'} · Kỳ kiểm kê: {audit.period} · Trạng thái: {audit.status}</p>
    <p>Mã biên bản: {audit._id} · Phiên bản: {audit.revision ?? 0} · Ngày lập: {formatStoredDate(audit.createdAt)}</p>
    {closed && <p>Ngày chốt: {formatStoredDate(audit.completedDate)}{audit.completedBy && ` · Người chốt: ${audit.completedBy}`}</p>}
    <p>{summary}</p>
    <table>
      <colgroup>{[4, 20, 14, 12, 12, 13, 25].map((width, i) => <col key={i} style={{ width: `${width}%` }} />)}</colgroup>
      <thead><tr>{['STT', 'Mã / tên tài sản', 'Kết quả kiểm đếm', 'Theo sổ', 'Thực tế', 'Người / ngày ghi nhận', 'Ghi chú, đề xuất và chênh lệch'].map(h => <th key={h} scope="col">{h}</th>)}</tr></thead>
      <tbody>{rows.map((row, i) => <tr key={i}>
        <td>{i + 1}</td><td>{[row.code, row.name, row.department !== audit.department && row.department].filter(Boolean).join('\n')}</td>
        <td>{row.result}</td><td>{condition(row.book, row.bookCondition)}</td><td>{condition(row.actual, row.condition)}</td>
        <td>{[row.by, row.date].filter(Boolean).join('\n')}</td>
        <td>{[row.note, row.recommendation && row.recommendation !== 'Không' && `Đề xuất: ${row.recommendation}`, row.exception].filter(Boolean).join('\n')}</td>
      </tr>)}</tbody>
    </table>
    {closed && <footer>{['Đại diện đơn vị', 'Người kiểm kê', 'Đại diện HCTH'].map(label =>
      <div key={label}><strong>{label}</strong><br /><i>(Ký, ghi rõ họ tên)</i></div>)}</footer>}
  </article>;
}

export default function InventoryReportActions({ audit }: { audit: InventoryAudit }) {
  const contentRef = useRef<HTMLDivElement>(null);
  const [printSnapshot, setPrintSnapshot] = useState<InventoryAudit | null>(null);
  const [exporting, setExporting] = useState(false);
  const filename = inventoryReportFilename(audit);
  const print = useReactToPrint({
    contentRef, documentTitle: filename, pageStyle,
    onAfterPrint: () => setPrintSnapshot(null),
    onPrintError: () => { setPrintSnapshot(null); toast.error('Không thể mở bản in kiểm kê.'); },
  });
  async function download() {
    setExporting(true);
    try {
      const workbook = await inventoryWorkbook(audit);
      const buffer = await workbook.xlsx.writeBuffer();
      assertPageSession();
      const url = URL.createObjectURL(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = filename + '.xlsx';
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch { toast.error('Không thể xuất kết quả kiểm kê. Vui lòng tải lại biên bản và thử lại.'); }
    finally { setExporting(false); }
  }
  const button = 'inline-flex min-h-11 items-center gap-2 rounded-md border px-3 text-sm hover:bg-muted focus-visible:outline-2 disabled:opacity-60';
  return <div className="flex flex-wrap gap-2">
    <button type="button" className={button} onClick={() => {
      try { assertPageSession(); } catch { toast.error('Phiên đăng nhập đã thay đổi. Vui lòng tải lại.'); return; }
      flushSync(() => setPrintSnapshot(audit));
      print();
    }}><Printer size={16} aria-hidden="true" />{audit.status === 'Hoàn tất' ? 'In biên bản để ký' : 'In phiếu đang kiểm'}</button>
    <button type="button" className={button} disabled={exporting} onClick={download}>
      <Download size={16} aria-hidden="true" />{exporting ? 'Đang xuất…' : 'Xuất kết quả Excel'}
    </button>
    {printSnapshot && <div hidden><div ref={contentRef}><Paper audit={printSnapshot} /></div></div>}
  </div>;
}
