import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createServer } from 'vite';

test('department preview follows the selected unit and uses the frozen report when one exists', async t => {
  const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null } });
  t.after(() => { if (storage) Object.defineProperty(globalThis, 'localStorage', storage); else delete globalThis.localStorage; });
  const vite = await createServer({ envDir: false, server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] } });
  t.after(() => vite.close());
  const { default: Preview } = await vite.ssrLoadModule('/src/components/InventoryDepartmentPreview.tsx');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  t.after(() => client.clear());
  const central = 'Văn phòng Cảng - Phòng Tài chính kế toán', branch = 'Cửa Lò - Phòng Kế toán tổng hợp';
  const show = (department, report) => renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(Preview, { department, report })));
  const key = department => ['equipments', 'inventory-product-preview', department];
  client.setQueryData(key(central), { department: central, assetCount: 5, products: [
    { name: 'Máy in', quantity: 3, specs: 'Laser' }, { name: 'Máy tính', quantity: 2 },
  ] });
  assert.match(show(central), /2 dòng sản phẩm · 5 mã tài sản/);
  assert.match(show(central), /<details><summary[^>]*>Xem danh sách sản phẩm/);
  assert.match(show(central), /Laser/);
  assert.match(show(branch), /Đang tải danh mục của Cửa Lò/);
  assert.doesNotMatch(show(branch), /Máy in|5 mã tài sản/);
  client.setQueryData(key(branch), { department: branch, assetCount: 0, products: [] });
  assert.match(show(branch), /0 dòng sản phẩm · 0 mã tài sản/);
  assert.doesNotMatch(show(branch), /<details>/);
  const codes = ['A1', 'A2', 'A3'];
  const report = { department: central, status: 'Đang kiểm kê',
    items: codes.map(equipmentCode => ({ equipmentCode, equipmentName: 'Máy quét', department: central })),
    productGroups: [{ key: 'g1', name: 'Máy quét', specs: 'A4', department: central, equipmentCodes: codes.slice(0, 2),
      individualFound: 0, individualMissing: 0, ledgerReference: 'S1' }],
    quantityLines: [{ reference: 'S2', equipmentCodes: ['A3'], extraIds: [] }],
    extras: [{ _id: 'x1', equipmentName: 'Tài sản ngoài sổ' }],
  };
  const frozen = show(central, report);
  assert.match(frozen, /Danh mục trong biên bản/);
  assert.match(frozen, /2 dòng sản phẩm · 3 mã tài sản/);
  assert.match(frozen, /Dòng sổ S1/);
  assert.match(frozen, /Dòng sổ S2/);
  assert.doesNotMatch(frozen, /Tài sản ngoài sổ|Máy in/);
});
