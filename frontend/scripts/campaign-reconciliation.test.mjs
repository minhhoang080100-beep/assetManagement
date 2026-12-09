import assert from 'node:assert/strict';
import test from 'node:test';
import ExcelJS from 'exceljs';
import { createServer } from 'vite';

test('the timing appendix preserves signed CL cells and identifies a late receipt separately', async t => {
  const vite = await createServer({ envDir: false, server: { middlewareMode: true, ws: false, watch: null } });
  t.after(() => vite.close());
  const { addReconciliationWorksheet } = await vite.ssrLoadModule('/src/lib/campaignReconciliation.ts');
  const book = new ExcelJS.Workbook();
  book.addWorksheet('CL').addRows([['Phòng A', 10], ['Phòng B', 9]]);
  addReconciliationWorksheet(book, {
    cutoff: '2026-12-01T00:00:00Z', entries: [], cases: [],
    totals: [{ location: 'Phòng A', name: 'Ghế', raw: 10, delta: 0, atCutoff: 10 },
      { location: 'Phòng B', name: 'Ghế', raw: 9, delta: -4, atCutoff: 5 }],
    late: [{ reference: 'MUON-01', equipmentCode: 'GHE-01', fromDepartment: 'A', toDepartment: 'B',
      effectiveOn: '2026-12-01', receivedAt: '2026-12-04T02:00:00Z', actor: 'nguoigiao' }],
  });
  const saved = new ExcelJS.Workbook();
  await saved.xlsx.load(await book.xlsx.writeBuffer());
  assert.deepEqual(saved.worksheets.map(s => s.name), ['CL', 'Đối chiếu biến động']);
  assert.equal(saved.worksheets[0].getCell('B2').value, 9);
  const rows = saved.worksheets[1].getSheetValues();
  assert.deepEqual(rows.find(r => r?.[1] === 'Phòng B').slice(4, 7), [9, -4, 5]);
  assert.equal(rows.find(r => r?.[1] === 'MUON-01')?.[2], 'GHE-01');
});
