import { useEffect, useRef, useState } from 'react';
import type { InventoryAudit, InventoryQuantityDefinition } from '../lib/types';
import { ledgerTemplate, readLedgerWorkbook, type InventoryLedgerPreview } from '../lib/inventoryLedgerImport';
import { downloadWorkbook } from '../lib/excel';
import { countButton, countInput } from './InventoryCountForms';

interface Props {
  audit: InventoryAudit;
  disabled: boolean;
  onCancel: () => void;
  onSave: (lines: InventoryQuantityDefinition[]) => void;
}

export default function InventoryQuantityImport({ audit, disabled, onCancel, onSave }: Props) {
  const [preview, setPreview] = useState<InventoryLedgerPreview | null>(null);
  const hasUnits = preview?.lines.some(line => line.unit?.trim());
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const request = useRef(0);
  useEffect(() => () => { request.current++; }, []);

  async function read(file?: File) {
    const id = ++request.current;
    setError('');
    setPreview(null);
    setReading(Boolean(file));
    if (!file) return;
    try {
      const result = await readLedgerWorkbook(file, audit);
      if (request.current === id) setPreview(result);
    } catch (e) {
      if (request.current === id) setError(e instanceof Error ? e.message : 'Không thể đọc tệp Excel.');
    } finally {
      if (request.current === id) setReading(false);
    }
  }

  async function download() {
    setDownloading(true);
    setError('');
    try { await downloadWorkbook(await ledgerTemplate(audit), 'So_ke_toan_' + audit._id + '.xlsx'); }
    catch { setError('Không thể tải mẫu sổ kế toán.'); }
    finally { setDownloading(false); }
  }

  return <section aria-label="Nhập sổ từ Excel" className="space-y-3 rounded-md border p-3">
    <p className="text-sm">Tải mẫu cho {audit.department}, kỳ {audit.period}. Mỗi dòng tương ứng một dòng sổ kế toán. Ô số lượng bỏ trống có nghĩa là chưa có số sổ.</p>
    <button type="button" className={countButton} disabled={disabled || downloading} onClick={() => void download()}>
      {downloading ? 'Đang chuẩn bị mẫu…' : 'Tải mẫu sổ kế toán'}
    </button>
    <label className="block text-sm">Chọn tệp Excel (.xlsx)
      <input type="file" accept=".xlsx" disabled={disabled} className={countInput} onChange={e => void read(e.target.files?.[0])} />
    </label>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    {reading && <p role="status" className="text-sm">Đang đọc các dòng sổ…</p>}
    {preview && <>
      {preview.historicalCounts && <p role="status" className="text-sm">{preview.referenceOnly
        ? 'Đây là sổ năm 2024. Bạn có thể xem để tham khảo. Để nhập cho kỳ này, hãy dùng mẫu với số liệu kế toán đúng kỳ.'
        : 'Số thực kiểm của năm 2024 chỉ hiển thị để tham khảo. Nhập tệp sẽ lấy số theo sổ, còn kết quả thực kiểm phải được ghi nhận trong biên bản.'}</p>}
      <div className="max-h-80 overflow-auto">
        <table className="w-full text-left text-sm">
          <caption className="pb-2 text-left font-medium">Xem trước {preview.lines.length} dòng sổ</caption>
          <thead className="sticky top-0 bg-slate-50"><tr>{['Dòng sổ', 'Tên tài sản', ...(hasUnits ? ['ĐVT'] : []), 'Theo sổ', ...(preview.historicalCounts ? ['Thực kiểm nguồn 2024'] : []), 'Cách kiểm', 'Số tài sản liên kết'].map(h => <th scope="col" key={h} className="p-2">{h}</th>)}</tr></thead>
          <tbody>{preview.lines.map((line, i) => <tr key={line.reference} className="border-t">
            <th scope="row" className="p-2 font-normal">{line.reference}</th><td className="p-2">{line.name}</td>
            {hasUnits && <td className="p-2">{line.unit?.trim() || '—'}</td>}
            <td className="p-2 tabular-nums">{line.bookQuantity ?? 'Chưa có'}</td>
            {preview.historicalCounts && <td className="p-2 tabular-nums">{preview.historicalCounts[i]}</td>}
            <td className="p-2">{line.mode === 'coded' ? 'Theo mã' : 'Theo lô'}</td><td className="p-2">{line.equipmentCodes.length}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </>}
    <div className="flex flex-wrap gap-2">
      {preview && !preview.referenceOnly && <button type="button" className={countButton} disabled={disabled || reading}
        onClick={() => onSave(preview.lines)}>Nhập {preview.lines.length} dòng sổ</button>}
      <button type="button" className={countButton} disabled={disabled} onClick={onCancel}>Đóng</button>
    </div>
  </section>;
}
