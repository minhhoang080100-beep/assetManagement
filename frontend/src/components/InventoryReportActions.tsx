import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useReactToPrint } from 'react-to-print';
import { useQueryClient } from '@tanstack/react-query';
import { Download, Printer } from 'lucide-react';
import toast from 'react-hot-toast';
import type { InventoryAudit } from '../lib/types';
import { formatStoredDate } from '../lib/storedDate';
import { inventoryRecorder, inventoryReport, inventoryReportFilename, inventoryWorkbook } from '../lib/inventoryReport';
import { inventoryClInspectorNames, inventoryClRows, inventoryClWorkbook } from '../lib/inventoryClWorkbook';
import { clExportFilename, downloadInventoryWorkbook } from '../lib/inventoryExport';
import { inventoryQuantityCoverage, inventoryQuantityTotals, quantityLineStatus } from '../lib/inventoryQuantityReport';
import api, { ApiError } from '../lib/api';
import { getErrorMessage } from '../lib/errors';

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

function QuantityPaper({ audit }: { audit: InventoryAudit }) {
  const lines = audit.quantityLines ?? [];
  if (!lines.length) return null;
  const coverage = inventoryQuantityCoverage(audit);
  return <section aria-label="Đối chiếu số lượng">
    <h2><b>Đối chiếu số lượng theo sổ kế toán và thực kiểm</b></h2>
    <p>Mã tài sản chưa gắn dòng sổ: {coverage.unlinkedItems} · Dòng ngoài sổ chưa gắn: {coverage.unlinkedExtras}</p>
    <table>
      <colgroup>{[23, 7, 7, 8, 6, 6, 16, 13, 14].map((width, i) => <col key={i} style={{ width: width + '%' }} />)}</colgroup>
      <thead><tr>{['Dòng sổ / tên tài sản', 'ĐVT', 'Theo sổ', 'Thực kiểm', 'Thừa', 'Thiếu', 'Kết quả / cách kiểm', 'Họ tên người kiểm kê', 'Người nhập / ngày'].map(h => <th scope="col" key={h}>{h}</th>)}</tr></thead>
      <tbody>{lines.map(line => <tr key={line._id}>
        <th scope="row">{line.reference}<br />{line.name}{line.note && <><br />Ghi chú: {line.note}</>}</th>
        <td>{line.unit || '—'}</td><td>{line.bookQuantity ?? '—'}</td><td>{line.actualQuantity ?? '—'}</td>
        <td>{(line.confirmed ? line.surplus : null) ?? '—'}</td><td>{(line.confirmed ? line.shortage : null) ?? '—'}</td>
        <td>{quantityLineStatus(line)}<br />{line.mode === 'coded' ? 'Theo mã' : 'Theo lô'}</td>
        <td>{line.inspectorName}</td><td>{[inventoryRecorder(line), formatStoredDate(line.checkedAt, '')].filter(Boolean).join('\n')}</td>
      </tr>)}</tbody>
    </table>
    <table><caption>Tổng theo đơn vị tính</caption>
      <thead><tr>{['ĐVT', 'Theo sổ', 'Thực kiểm', 'Thừa', 'Thiếu', 'Dòng đã xác nhận'].map(h => <th key={h} scope="col">{h}</th>)}</tr></thead>
      <tbody>{inventoryQuantityTotals(lines).map(group => <tr key={group.unit}><th scope="row">{group.unit}</th>
        {[group.book, group.actual, group.surplus, group.shortage].map((n, i) => <td key={i}>{n ?? '—'}</td>)}
        <td>{group.completed}/{group.lines}</td></tr>)}</tbody>
    </table>
    <p>Dấu — là chưa đủ số liệu. Số thực kiểm của dòng đang kiểm là số tạm. Thừa và thiếu được cộng riêng theo từng dòng cùng ĐVT.</p>
  </section>;
}

function CountPaper({ audit }: { audit: InventoryAudit }) {
  const closed = audit.status === 'Hoàn tất';
  const inspectors = inventoryClInspectorNames(audit);
  const rows = inventoryClRows(audit);
  return <article className="inventory-paper" lang="vi">
    <p>CÔNG TY CỔ PHẦN CẢNG NGHỆ TĨNH</p>
    <h1>{closed ? 'BIÊN BẢN KIỂM KÊ SỐ LƯỢNG' : 'PHIẾU KIỂM ĐẾM SỐ LƯỢNG'}</h1>
    <p><strong>{audit.title}</strong></p>
    <p>Đơn vị: {audit.department || 'Theo từng dòng bên dưới'} · Kỳ kiểm kê: {audit.period}</p>
    <p>Ngày lập: {formatStoredDate(audit.createdAt)}{closed && ' · Ngày chốt: ' + formatStoredDate(audit.completedDate)}</p>
    <p>Người trực tiếp kiểm kê: {inspectors.join(', ') || '........................................................'}</p>
    <table>
      <colgroup>{[5, 32, 7, 10, 10, 8, 8, 20].map((width, i) => <col key={i} style={{ width: width + '%' }} />)}</colgroup>
      <thead><tr>{['STT', 'Tên, quy cách tài sản', 'ĐVT', 'Theo sổ kế toán', 'Thực kiểm', 'Thừa', 'Thiếu', 'Ghi chú'].map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
      <tbody>{rows.map((row, i) => <tr key={i}>
        <td>{i + 1}</td><td>{[row.name, row.specs, row.department !== audit.department && row.department].filter(Boolean).join('\n')}</td>
        <td>{row.unit}</td><td>{row.book}</td><td>{row.actual}</td><td>{row.surplus}</td><td>{row.shortage}</td><td>{row.note}</td>
      </tr>)}</tbody>
    </table>
    <footer>{['Đại diện đơn vị', 'Người kiểm kê', 'Đại diện HCTH'].map(label =>
      <div key={label}><strong>{label}</strong><br /><i>(Ký, ghi rõ họ tên)</i></div>)}</footer>
  </article>;
}

function HistoricalPaper({ audit }: { audit: InventoryAudit }) {
  const { rows, grouped, observedGroupedItems, closed, kind, summary, inspectors } = inventoryReport(audit);
  const condition = (status: string, percent: number | null) =>
    [status, percent == null ? '' : `${percent}%`].filter(Boolean).join(' · ');
  return <article className="inventory-paper" lang="vi">
    <p>CÔNG TY CỔ PHẦN CẢNG NGHỆ TĨNH</p>
    <h1>{kind.toLocaleUpperCase('vi-VN')}</h1>
    <p><b>{audit.title}</b></p>
    <p>Đơn vị: {audit.department || '—'} · Kỳ kiểm kê: {audit.period} · Trạng thái: {audit.status}</p>
    <p>Mã biên bản: {audit._id} · Phiên bản: {audit.revision ?? 0} · Ngày lập: {formatStoredDate(audit.createdAt)}</p>
    {closed && <p>Ngày chốt: {formatStoredDate(audit.completedDate)}{audit.completedBy && ` · Người chốt: ${audit.completedBy}`}</p>}
    <p><b>Họ tên người kiểm kê</b> {inspectors.length ? inspectors.join(', ') : 'Chưa ghi nhận'}</p>
    <p>{summary}</p>
    <table>
      <colgroup>{(grouped ? [4, 18, 12, 6, 6, 8, 8, 12, 12, 14] : [4, 17, 12, 10, 10, 14, 14, 19]).map((width, i) => <col key={i} style={{ width: `${width}%` }} />)}</colgroup>
      <thead><tr>{['STT', 'Tên tài sản / mã', 'Kết quả kiểm đếm', ...(grouped ? ['SL danh mục', 'SL thực kiểm'] : []),
        'Tình trạng theo sổ', 'Tình trạng thực tế', 'Họ tên người kiểm kê', 'Người nhập / ngày ghi nhận', 'Ghi chú, đề xuất và chênh lệch'].map(h => <th key={h} scope="col">{h}</th>)}</tr></thead>
      <tbody>{rows.map((row, i) => <tr key={i}>
        <td>{i + 1}</td><td>{[row.code, row.name, row.specs, row.department !== audit.department && row.department, row.ledger && 'Dòng sổ ' + row.ledger].filter(Boolean).join('\n')}</td>
        <td>{row.result}</td>{grouped && <><td>{row.catalogQuantity ?? '—'}</td><td>{row.verifiedQuantity ?? '—'}</td></>}
        <td>{condition(row.book, row.bookCondition)}</td><td>{condition(row.actual, row.condition)}</td>
        <td>{row.inspector}</td><td>{[row.by, row.date].filter(Boolean).join('\n')}</td>
        <td>{[row.note, row.recommendation && row.recommendation !== 'Không' && `Đề xuất: ${row.recommendation}`, row.exception].filter(Boolean).join('\n')}</td>
      </tr>)}</tbody>
    </table>
    {observedGroupedItems.length > 0 && <section>
      <h2><b>Kết quả đã ghi riêng theo mã</b></h2>
      <table><thead><tr>{['Mã / tên tài sản', 'Kết quả', 'Tình trạng theo sổ', 'Tình trạng thực tế', 'Người kiểm kê', 'Người nhập / ngày', 'Ghi chú và đề xuất'].map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
        <tbody>{observedGroupedItems.map(row => <tr key={row.code}>
          <th scope="row">{row.code}<br />{row.name}</th><td>{row.result}</td><td>{condition(row.book, row.bookCondition)}</td>
          <td>{condition(row.actual, row.condition)}</td><td>{row.inspector}</td><td>{[row.by, row.date].filter(Boolean).join('\n')}</td>
          <td>{[row.note, row.recommendation, row.exception].filter(Boolean).join('\n')}</td>
        </tr>)}</tbody>
      </table>
    </section>}
    <QuantityPaper audit={audit} />
    {closed && <footer>{['Đại diện đơn vị', 'Người kiểm kê', 'Đại diện HCTH'].map(label =>
      <div key={label}><strong>{label}</strong><br /><i>(Ký, ghi rõ họ tên)</i></div>)}</footer>}
  </article>;
}

export default function InventoryReportActions({ audit }: { audit: InventoryAudit }) {
  const queryClient = useQueryClient();
  const contentRef = useRef<HTMLDivElement>(null);
  const [printSnapshot, setPrintSnapshot] = useState<InventoryAudit | null>(null);
  const [preparing, setPreparing] = useState<'print' | 'excel' | 'historical' | null>(null);
  const print = useReactToPrint({
    contentRef, documentTitle: () => contentRef.current?.dataset.printTitle || inventoryReportFilename(audit), pageStyle,
    onAfterPrint: () => setPrintSnapshot(null),
    onPrintError: () => { setPrintSnapshot(null); toast.error('Không thể mở bản in kiểm kê.'); },
  });
  async function exportReport(format: 'print' | 'excel' | 'historical') {
    setPreparing(format);
    try {
      const current = await api.get<InventoryAudit>('/api/inventory/audits/' + encodeURIComponent(audit._id));
      if (format === 'print') {
        flushSync(() => setPrintSnapshot(current));
        print();
        return;
      }
      if (current.status !== 'Hoàn tất') throw new Error('Chốt biên bản trước khi xuất kết quả Excel.');
      if (format === 'historical') {
        await downloadInventoryWorkbook(await inventoryWorkbook(current), inventoryReportFilename(current) + '.xlsx');
      } else {
        await downloadInventoryWorkbook(await inventoryClWorkbook(current), clExportFilename([current]));
      }
    } catch (error: unknown) {
      if (error instanceof ApiError && [403, 404].includes(error.status)) {
        void queryClient.invalidateQueries({ queryKey: ['inventory-audits'] });
      }
      toast.error(getErrorMessage(error, 'Không thể tải biên bản để in hoặc xuất Excel.'));
    } finally { setPreparing(null); }
  }
  const button = 'inline-flex min-h-11 items-center gap-2 rounded-md border px-3 text-sm hover:bg-muted focus-visible:outline-2 disabled:opacity-60';
  return <div className="flex flex-wrap gap-2">
    <button type="button" className={button} disabled={!!preparing} onClick={() => void exportReport('print')}>
      <Printer size={16} aria-hidden="true" />{preparing === 'print' ? 'Đang chuẩn bị bản in…' : audit.status === 'Hoàn tất' ? 'In biên bản để ký' : 'In phiếu đang kiểm'}
    </button>
    {audit.status === 'Hoàn tất' && <button type="button" className={button} disabled={!!preparing} onClick={() => void exportReport('excel')}>
      <Download size={16} aria-hidden="true" />{preparing === 'excel' ? 'Đang xuất…' : 'Xuất Excel theo mẫu CL'}
    </button>}
    {audit.status === 'Hoàn tất' && audit.inventoryMode !== 'quantity' && <button type="button" className={button}
      disabled={!!preparing} onClick={() => void exportReport('historical')}>
      {preparing === 'historical' ? 'Đang xuất…' : 'Xuất chi tiết biên bản cũ'}
    </button>}
    {printSnapshot && <div hidden><div ref={contentRef} data-print-title={inventoryReportFilename(printSnapshot)}>
      {printSnapshot.status !== 'Hoàn tất' || printSnapshot.inventoryMode === 'quantity'
        ? <CountPaper audit={printSnapshot} /> : <HistoricalPaper audit={printSnapshot} />}
    </div></div>}
  </div>;
}
