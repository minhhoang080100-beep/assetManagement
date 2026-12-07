import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

test('department preview follows the selected unit and uses the frozen report when one exists', async t => {
  const vite = await createServer({ envDir: false, server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] } });
  t.after(() => vite.close());
  const { default: Preview } = await vite.ssrLoadModule('/src/components/InventoryDepartmentPreview.tsx');
  const central = 'Văn phòng Cảng - Phòng Tài chính kế toán', branch = 'Cửa Lò - Phòng Kế toán tổng hợp';
  const show = (department, activeEquipments, report) => renderToStaticMarkup(createElement(Preview, { department, activeEquipments, report }));
  const catalog = [
    { code: 'P1', name: 'Máy in', department: central, specs: 'Laser' },
    { code: 'P2', name: 'máy  IN', department: central, specs: 'laser' },
    { code: 'P3', name: 'Máy in', department: central, specs: 'Kim' },
    { code: 'S1', name: 'Máy chiếu', department: branch },
  ];
  assert.match(show(central, catalog), /2 dòng sản phẩm · 3 tài sản/);
  assert.doesNotMatch(show(central, catalog), /P1|P2|P3/);
  assert.match(show(central, catalog), /<details><summary[^>]*>Xem danh sách sản phẩm/);
  assert.match(show(central, catalog), /Laser/);
  assert.match(show(central, catalog), /Kim/);
  assert.match(show(branch), /Đang tải danh mục của Cửa Lò/);
  assert.doesNotMatch(show(branch), /0 tài sản/);
  assert.match(show(branch, catalog), /1 dòng sản phẩm · 1 tài sản/);
  assert.doesNotMatch(show(branch, catalog), /Máy in/);
  assert.match(show(branch, []), /0 dòng sản phẩm · 0 tài sản/);
  assert.doesNotMatch(show(branch, []), /<details>/);
  const codes = ['A1', 'A2', 'A3'];
  const report = { department: central, status: 'Đang kiểm kê',
    items: codes.map(equipmentCode => ({ equipmentCode, equipmentName: 'Máy quét', department: central })),
    productGroups: [{ key: 'g1', name: 'Máy quét', specs: 'A4', department: central, equipmentCodes: codes.slice(0, 2),
      individualFound: 0, individualMissing: 0, ledgerReference: 'S1' }],
    quantityLines: [{ reference: 'S2', equipmentCodes: ['A3'], extraIds: [] }],
    extras: [{ _id: 'x1', equipmentName: 'Tài sản ngoài sổ' }],
  };
  const frozen = show(central, catalog, report);
  assert.match(frozen, /Danh mục trong biên bản/);
  assert.match(frozen, /2 dòng sản phẩm · 3 tài sản/);
  assert.doesNotMatch(frozen, /A1|A2|A3/);
  assert.match(frozen, /Dòng sổ S1/);
  assert.match(frozen, /Dòng sổ S2/);
  assert.doesNotMatch(frozen, /Tài sản ngoài sổ|Máy in/);
});
