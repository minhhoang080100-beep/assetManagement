import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createServer } from 'vite';

test('inventory navigation, recording, assignment and closing follow distinct permissions', async t => {
  const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null } });
  t.after(() => { if (storage) Object.defineProperty(globalThis, 'localStorage', storage); else delete globalThis.localStorage; });
  const vite = await createServer({ envDir: false, server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] } });
  t.after(() => vite.close());
  const { default: Card } = await vite.ssrLoadModule('/src/components/InventoryAuditCard.tsx');
  const { default: CounterForm } = await vite.ssrLoadModule('/src/components/InventoryCounterForm.tsx');
  const { default: TopNav } = await vite.ssrLoadModule('/src/components/TopNav.tsx');
  const audit = {
    _id: 'A1', title: 'Kiểm kê', period: '2026', department: 'Kho', status: 'Đang kiểm kê', createdAt: '2026-11-25',
    items: [{ equipmentCode: 'TB1', equipmentName: 'Máy đo', department: 'Kho', presence: 'found' }],
  };
  function render(role, changes = {}) {
    const user = { role, username: 'fixture', fullName: 'Người kiểm', department: 'Kho' };
    const page = createElement(Card, { audit: { ...audit, ...changes }, isHcth: role === 'HCTH', open: true, onToggle() {} });
    return renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
      createElement(MemoryRouter, null, createElement(TopNav, { user, onLogout() {} }),
        createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: { user } }) },
          createElement(Route, { index: true, element: page }))))));
  }
  const reader = render('USER');
  assert.match(reader, /href="\/inventory"/);
  assert.doesNotMatch(reader, /Ghi kết quả cho|Phân công người kiểm đếm|Chốt biên bản/);
  const counter = render('USER', { canRecord: true });
  assert.match(counter, /Ghi kết quả cho TB1/);
  assert.match(counter, /Ghi tài sản ngoài sổ/);
  assert.doesNotMatch(counter, /Phân công người kiểm đếm|Chốt biên bản/);
  const admin = render('ADMIN');
  assert.doesNotMatch(admin, /Ghi kết quả cho|Phân công người kiểm đếm|Chốt biên bản/);
  const hcth = render('HCTH');
  assert.match(hcth, /Ghi kết quả cho TB1/);
  assert.match(hcth, /Phân công người kiểm đếm/);
  assert.match(hcth, /Chốt biên bản/);
  for (const role of ['USER', 'HCTH']) {
    const closed = render(role, { status: 'Hoàn tất', canRecord: true });
    assert.doesNotMatch(closed, /Ghi kết quả cho|Phân công người kiểm đếm|Chốt biên bản/);
    assert.match(closed, /In biên bản để ký/);
  }
  const client = new QueryClient();
  const person = { _id: 'u1', username: 'fixture', fullName: 'Nhân viên', department: 'Kho', identityVersion: 2 };
  client.setQueryData(['inventory-counter-candidates'], [person]);
  const form = renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(CounterForm, { assigned: [{ ...person, userId: person._id, identityVersion: 0 }], busy: false, outdated: false })));
  assert.match(form, /Xác nhận lại Nhân viên/);
  assert.match(form, /Lý do hoặc căn cứ thay đổi phân công \(bắt buộc\)/);
  assert.match(form, /<textarea[^>]+required=""/);
});
