import { Fragment, useState } from 'react';
import { inventoryQuantityCoverage, inventoryQuantityTotals, productActualQuantity, quantityLineStatus } from '../lib/inventoryQuantityReport';
import { inventoryDeviceNames, inventoryExtraNames } from '../lib/inventoryDeviceNames';
import type { AuthUser, InventoryAudit, InventoryQuantityDefinition, InventoryQuantityLine } from '../lib/types';
import { countButton, countInput } from './InventoryCountForms';
import { InventoryQuantityCountForm, InventoryQuantityDefinitionForm } from './InventoryQuantityForms';
import InventoryQuantityImport from './InventoryQuantityImport';

export type QuantityEditor =
  | { kind: 'quantity'; action: 'ledger'; line?: InventoryQuantityLine }
  | { kind: 'quantity'; action: 'import' }
  | { kind: 'quantity'; action: 'count' | 'remove'; line: InventoryQuantityLine };

type QuantityRequest = { method: 'post' | 'put'; suffix: string; body: object; message: string };
type Props = {
  audit: InventoryAudit; user: AuthUser; canManage: boolean; canRecord: boolean; knownScope: boolean; inspectorNames: string[];
  editor: QuantityEditor | null; blocked: boolean; disabled: boolean;
  onEdit: (next: QuantityEditor | null) => void; onSave: (request: QuantityRequest) => void;
};

const showNumber = (value: number | null) => value == null ? '—' : value.toLocaleString('vi-VN');
const tableNumber = 'whitespace-nowrap px-3 py-2 text-right tabular-nums';
const pageSize = 25;

export default function InventoryQuantitySection({ audit, user, canManage, canRecord, knownScope, inspectorNames, editor, blocked, disabled, onEdit, onSave }: Props) {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const lines = audit.quantityLines ?? [];
  const hasUnits = lines.some(line => line.unit?.trim());
  const coverage = inventoryQuantityCoverage(audit);
  const term = search.trim().normalize('NFC').toLocaleLowerCase('vi');
  const shown = lines.filter(line => (line.reference + ' ' + line.name).normalize('NFC').toLocaleLowerCase('vi').includes(term));
  const pages = Math.max(1, Math.ceil(shown.length / pageSize));
  const currentPage = Math.min(page, pages);
  const slice = shown.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const free = !blocked && !editor;
  const items = new Map(audit.items.map(item => [item.equipmentCode, item]));
  const itemNames = inventoryDeviceNames(audit.items);
  const products = new Map((audit.productGroups ?? []).flatMap(group => group.equipmentCodes.map(code => [code, group] as const)));
  const extraNames = inventoryExtraNames(audit.extras ?? []);
  const extrasById = new Map(audit.extras?.map(extra => [extra._id, extra]));
  const base = '/quantity-lines';
  function saveLedger(data: InventoryQuantityDefinition) {
    if (editor?.action !== 'ledger') return;
    onSave({ method: editor.line ? 'put' : 'post', suffix: base + (editor.line ? '/' + encodeURIComponent(editor.line._id) : ''),
      body: data, message: 'Đã lưu dòng sổ kế toán' });
  }

  return <section aria-label="Đối chiếu số lượng" className="min-w-0 space-y-3 rounded-lg border p-3 sm:p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h4 className="font-semibold">Đối chiếu số lượng</h4>
        <p className="text-sm text-muted-foreground">{lines.filter(line => line.confirmed).length}/{lines.length} dòng đã xác nhận thực kiểm</p>
      </div>
      {canManage && free && <div className="flex flex-wrap gap-2">
        <button type="button" className={countButton} onClick={() => onEdit({ kind: 'quantity', action: 'ledger' })}>Thêm dòng sổ</button>
        {audit.creationScope === 'department' && <button type="button" className={countButton}
          onClick={() => onEdit({ kind: 'quantity', action: 'import' })}>Nhập sổ từ Excel</button>}
      </div>}
    </div>
    {knownScope && audit.creationScope === 'selection' && <p className="text-sm text-muted-foreground">Số liệu đối chiếu chỉ áp dụng cho các tài sản thuộc phạm vi biên bản này.</p>}
    {!knownScope && audit.status === 'Đang kiểm kê' && <p className="text-sm text-muted-foreground">Biên bản chưa xác định được phạm vi của một đơn vị. Hãy lập biên bản theo đơn vị để nhập dòng sổ kế toán.</p>}
    {editor?.action === 'ledger' && !editor.line && <InventoryQuantityDefinitionForm audit={audit} disabled={disabled} onSave={saveLedger} onCancel={() => onEdit(null)} />}
    {editor?.action === 'import' && <InventoryQuantityImport audit={audit} disabled={disabled} onCancel={() => onEdit(null)}
      onSave={definitions => onSave({ method: 'post', suffix: base + '/import', body: { lines: definitions }, message: 'Đã nhập các dòng sổ kế toán' })} />}
    {!lines.length && <p className="text-sm text-muted-foreground">Biên bản chưa có dòng sổ kế toán để đối chiếu số lượng.</p>}
    {lines.length > 0 && <>
      <p className="text-sm text-muted-foreground">Tài sản chưa gắn dòng sổ: {coverage.unlinkedItems} · Dòng ngoài sổ chưa gắn: {coverage.unlinkedExtras}</p>
      <label className="block max-w-md text-sm">Tìm dòng sổ kế toán
        <input type="search" disabled={!free} value={search} onChange={event => { setSearch(event.target.value); setPage(1); }}
          placeholder="Mã dòng hoặc tên tài sản" className={countInput} />
      </label>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-sm">
          <caption className="sr-only">Số lượng theo sổ kế toán và số lượng thực kiểm của từng dòng</caption>
          <thead className="bg-slate-50"><tr>
            <th scope="col" className="px-2 py-2">Dòng sổ kế toán</th>
            {hasUnits && <th scope="col" className="px-2 py-2">ĐVT</th>}
            <th scope="col" className={tableNumber}>Theo sổ</th><th scope="col" className={tableNumber}>Thực kiểm</th>
            <th scope="col" className={tableNumber}>Thừa</th><th scope="col" className={tableNumber}>Thiếu</th>
            <th scope="col" className="px-2 py-2">Kết quả</th>
          </tr></thead>
          <tbody>{slice.map(line => {
            const rowEditor = editor && 'line' in editor && editor.line?._id === line._id ? editor : null;
            const linePath = base + '/' + encodeURIComponent(line._id);
            return <Fragment key={line._id}><tr className="border-t align-top">
              <th scope="row" className="min-w-32 px-2 py-2 text-left font-normal"><strong>{line.reference}</strong><br />{line.name}</th>
              {hasUnits && <td className="px-2 py-2">{line.unit?.trim() || '—'}</td>}
              <td className={tableNumber}>{showNumber(line.bookQuantity)}</td>
              <td className={tableNumber}>{showNumber(line.actualQuantity)}</td>
              <td className={tableNumber}>{showNumber(line.confirmed ? line.surplus : null)}</td>
              <td className={tableNumber}>{showNumber(line.confirmed ? line.shortage : null)}</td>
              <td className="min-w-32 px-2 py-2">{quantityLineStatus(line)}{line.inspectorName && <span className="block text-muted-foreground">Người kiểm kê: {line.inspectorName}</span>}</td>
            </tr><tr><td colSpan={hasUnits ? 7 : 6} className="space-y-2 px-2 pb-3">
              <details className="text-sm">
                <summary className="w-fit cursor-pointer py-2 font-medium">{line.mode === 'bulk' ? 'Chi tiết lô' :
                  'Tài sản liên kết (' + (line.equipmentCodes.length + line.extraIds.length) + ')'}</summary>
                {line.mode === 'bulk' ? <p>Đếm số lượng trực tiếp theo lô.</p> : <ul className="list-inside list-disc">
                  {line.equipmentCodes.map(code => {
                    const product = products.get(code);
                    if (product && audit.inventoryMode === 'quantity') {
                      if (product.equipmentCodes[0] !== code) return null;
                      const actual = productActualQuantity(product);
                      const unit = product.count?.unit || line.unit;
                      return <li key={product.key}>{product.name}{product.specs && ' · ' + product.specs} · Thực kiểm: {actual ?? 'Chưa kiểm'}{actual != null && unit && ' ' + unit}</li>;
                    }
                    const item = items.get(code);
                    const result = item?.presence === 'found' ? 'Đã thấy' : item?.presence === 'missing' ? 'Không tìm thấy'
                      : product?.count ? 'Đã đếm theo nhóm · chưa kiểm riêng' : 'Chưa kiểm';
                    return <li key={code}>{itemNames.get(code) ?? 'Chưa có tên tài sản'} · {result}</li>;
                  })}
                  {line.extraIds.map(id => {
                    const extra = extrasById.get(id);
                    return <li key={id}>{extraNames.get(id) ?? 'Chưa có tên tài sản'} · Ngoài sổ{extra && ' · ' + (extra.actualQuantity ?? 1) + (extra.unit ? ' ' + extra.unit : '')}</li>;
                  })}
                </ul>}
                {line.note && <p className="whitespace-pre-wrap break-words">Ghi chú: {line.note}</p>}
              </details>
              {free && <div className="flex flex-wrap gap-2">
                {canRecord && <button type="button" className={countButton} aria-label={'Ghi thực kiểm cho ' + line.reference}
                  onClick={() => onEdit({ kind: 'quantity', action: 'count', line })}>Ghi thực kiểm</button>}
                {canManage && <>
                  <button type="button" className={countButton} aria-label={'Sửa dòng sổ ' + line.reference}
                    onClick={() => onEdit({ kind: 'quantity', action: 'ledger', line })}>Sửa dòng sổ</button>
                  <button type="button" className={countButton} aria-label={'Bỏ dòng sổ ' + line.reference}
                    onClick={() => onEdit({ kind: 'quantity', action: 'remove', line })}>Bỏ dòng sổ</button>
                </>}
              </div>}
              {rowEditor?.action === 'ledger' && <InventoryQuantityDefinitionForm audit={audit} line={rowEditor.line} disabled={disabled}
                onSave={saveLedger} onCancel={() => onEdit(null)} />}
              {rowEditor?.action === 'count' && <InventoryQuantityCountForm line={rowEditor.line} user={user} inspectorNames={inspectorNames}
                disabled={disabled} onCancel={() => onEdit(null)} onSave={count => onSave({ method: 'put', suffix: linePath + '/count', body: count,
                  message: count.confirmed ? 'Đã xác nhận thực kiểm' : 'Đã lưu kết quả đếm tạm thời' })} />}
              {rowEditor?.action === 'remove' && <div className="space-y-2 rounded border bg-slate-50 p-3">
                <p>Bỏ dòng sổ “{line.reference} · {line.name}” và kết quả đối chiếu của dòng này?</p>
                <div className="flex flex-wrap gap-2">
                  <button type="button" disabled={disabled} className={countButton} onClick={() => onSave({
                    method: 'post', suffix: linePath + '/remove', body: {}, message: 'Đã bỏ dòng sổ kế toán',
                  })}>Xác nhận bỏ dòng sổ</button>
                  <button type="button" disabled={disabled} className={countButton} onClick={() => onEdit(null)}>Hủy</button>
                </div>
              </div>}
            </td></tr></Fragment>;
          })}</tbody>
        </table>
      </div>
      {!shown.length && <p className="text-sm">Không có dòng sổ khớp điều kiện tìm kiếm.</p>}
      {pages > 1 && <nav aria-label="Trang dòng sổ kế toán" className="flex items-center gap-2 text-sm">
        <button type="button" className={countButton} disabled={!free || currentPage === 1} onClick={() => setPage(currentPage - 1)}>Trang trước</button>
        <span>Trang {currentPage}/{pages}</span>
        <button type="button" className={countButton} disabled={!free || currentPage === pages} onClick={() => setPage(currentPage + 1)}>Trang sau</button>
      </nav>}
      <p className="text-sm text-muted-foreground">Dấu — là chưa đủ số liệu. Chênh lệch được tính khi có số sổ và đã xác nhận thực kiểm.</p>
      {hasUnits && <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <caption className="pb-1 text-left font-medium">Tổng theo đơn vị tính</caption>
          <thead><tr className="bg-slate-50"><th scope="col" className="px-2 py-2 text-left">Đơn vị</th>
            {['Theo sổ', 'Thực kiểm', 'Thừa', 'Thiếu', 'Đã xác nhận'].map(label => <th scope="col" key={label} className={tableNumber}>{label}</th>)}
          </tr></thead>
          <tbody>{inventoryQuantityTotals(lines).map(group => <tr key={group.unit} className="border-t">
            <th scope="row" className="px-2 py-2 text-left font-medium">{group.unit || 'Chưa có ĐVT'}</th>
            {[group.book, group.actual, group.surplus, group.shortage].map((value, i) => <td key={i} className={tableNumber}>{showNumber(value)}</td>)}
            <td className={tableNumber}>{group.completed}/{group.lines}</td>
          </tr>)}</tbody>
        </table>
      </div>}
    </>}
  </section>;
}
