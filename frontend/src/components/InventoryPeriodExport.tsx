import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import api from '../lib/api';
import { getErrorMessage } from '../lib/errors';
import { inventoryClWorkbook } from '../lib/inventoryClWorkbook';
import { clExportFilename, downloadInventoryWorkbook, inventoryPeriodKey, reportDepartments } from '../lib/inventoryExport';
import { formatStoredDate } from '../lib/storedDate';
import type { InventoryAudit } from '../lib/types';
import { countButton, countInput } from './InventoryCountForms';

export default function InventoryPeriodExport({ audits }: { audits: InventoryAudit[] }) {
  const client = useQueryClient();
  const [selectedPeriod, setSelectedPeriod] = useState('');
  const [ids, setIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const closed = audits.filter(audit => audit.status === 'Hoàn tất');
  const periods = new Map(closed.map(audit => [inventoryPeriodKey(audit.period), audit.period]));
  const period = periods.has(selectedPeriod) ? selectedPeriod : periods.keys().next().value || '';
  const options = closed.filter(audit => inventoryPeriodKey(audit.period) === period)
    .map(audit => ({ audit, departments: reportDepartments(audit) }))
    .sort((a, b) => a.departments.join(', ').localeCompare(b.departments.join(', '), 'vi'));
  const selected = new Set(ids);
  const selectedOptions = options.filter(({ audit }) => selected.has(audit._id));
  const usedDepartments = new Set(selectedOptions.flatMap(({ departments }) => departments.map(inventoryPeriodKey)));

  async function exportSelected() {
    if (busy || !selectedOptions.length) return;
    setBusy(true);
    setError('');
    try {
      const current = await api.get<InventoryAudit[]>('/api/inventory/audits');
      const byId = new Map(current.map(audit => [audit._id, audit]));
      const seen = new Set<string>();
      const reports = selectedOptions.map(option => {
        const audit = byId.get(option.audit._id);
        if (!audit || audit.status !== 'Hoàn tất' || inventoryPeriodKey(audit.period) !== period) {
          throw new Error('Danh sách biên bản đã thay đổi. Hãy kiểm tra lại các bộ phận đã chọn.');
        }
        const departments = reportDepartments(audit).map(inventoryPeriodKey);
        if (!departments.length || departments.some(name => seen.has(name))) {
          throw new Error('Chọn một biên bản có bộ phận xác định cho mỗi bộ phận trong kỳ.');
        }
        departments.forEach(name => seen.add(name));
        return audit;
      });
      reports.sort((a, b) => reportDepartments(a).join(', ').localeCompare(reportDepartments(b).join(', '), 'vi'));
      await downloadInventoryWorkbook(await inventoryClWorkbook(reports), clExportFilename(reports));
    } catch (reason) {
      setError(getErrorMessage(reason, 'Không thể xuất Excel. Vui lòng thử lại.'));
      void client.invalidateQueries({ queryKey: ['inventory-audits'] });
    } finally {
      setBusy(false);
    }
  }

  return <details className="mx-4 mb-3 rounded-md border px-3">
    <summary className="w-fit cursor-pointer py-3 text-sm font-medium">Xuất Excel theo bộ phận</summary>
    {!closed.length ? <p className="pb-3 text-sm">Chưa có biên bản đã chốt.</p> :
      <fieldset disabled={busy} className="space-y-3 pb-3">
        <label className="block max-w-sm text-sm">Kỳ kiểm kê
          <select className={countInput} value={period} onChange={event => {
            setSelectedPeriod(event.target.value); setIds([]); setError('');
          }}>{[...periods].map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>
        </label>
        <p className="text-sm">Chọn một hoặc nhiều bộ phận. Mỗi bộ phận chọn một biên bản đã chốt.</p>
        <div className="max-h-72 overflow-auto">{options.map(({ audit, departments }) => {
          const checked = selected.has(audit._id);
          const overlaps = !checked && departments.some(name => usedDepartments.has(inventoryPeriodKey(name)));
          return <label key={audit._id} className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={checked} disabled={!departments.length || overlaps} onChange={event => {
              setIds(event.target.checked ? [...ids, audit._id] : ids.filter(id => id !== audit._id)); setError('');
            }} />
            <span>{departments.join(', ') || 'Chưa xác định bộ phận'} · {audit.title} · Chốt {formatStoredDate(audit.completedDate)}
              {audit.recountOf && ' · Kiểm kê lại'}{audit.creationScope === 'selection' && ' · Một phần danh mục'}</span>
          </label>;
        })}</div>
        {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
        <button type="button" className={countButton + ' inline-flex items-center gap-2'}
          disabled={busy || !selectedOptions.length} onClick={() => void exportSelected()}>
          <Download size={16} aria-hidden="true" />{busy ? 'Đang xuất…' : 'Xuất Excel các bộ phận đã chọn'}
        </button>
      </fieldset>}
  </details>;
}
