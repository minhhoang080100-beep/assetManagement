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
  const { InventoryObservationForm, InventoryExtraForm } = await vite.ssrLoadModule('/src/components/InventoryCountForms.tsx');
  const { default: TopNav } = await vite.ssrLoadModule('/src/components/TopNav.tsx');
  const audit = {
    _id: 'A1', title: 'Kiểm kê', period: '2026', department: 'Kho', status: 'Đang kiểm kê', createdAt: '2026-11-25',
    items: [{ equipmentCode: 'TB1', equipmentName: 'Máy đo', department: 'Kho', presence: 'found' }],
  };
  function render(role, changes = {}, isNamedAccount = true) {
    const user = { role, username: 'fixture', fullName: 'Người kiểm', department: 'Kho', isNamedAccount };
    const page = createElement(Card, { audit: { ...audit, ...changes }, user, open: true, onToggle() {} });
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
  assert.doesNotMatch(render('USER', { canRecord: true }, false), /Ghi kết quả cho/);

  const recorded = render('USER', {
    items: [{ ...audit.items[0], checkedByName: 'Nhân viên nhập liệu', checkedBy: 'nv_nhap', inspectorName: 'Nguyễn An' },
      { ...audit.items[0], equipmentCode: 'TB2', presence: 'missing', checkedBy: 'tai_khoan_cu' }],
    extras: [{ _id: 'e1', equipmentName: 'Quạt', inspectorName: 'Lê Bình', checkedBy: 'hcth', checkedAt: '2026-12-07' }],
  });
  assert.match(recorded, /Người kiểm kê: Nguyễn An/);
  assert.match(recorded, /Người kiểm kê: Lê Bình/);
  assert.match(recorded, /Người kiểm kê: Chưa ghi nhận họ tên/);
  assert.match(recorded, /Ghi nhận trên hệ thống: Nhân viên nhập liệu \(nv_nhap\)/);
  assert.doesNotMatch(recorded, /Người kiểm kê: (tai_khoan_cu|Nhân viên nhập liệu|hcth)/);

  const operator = { role: 'HCTH', username: 'hcth', fullName: 'Phòng HCTH' };
  const individual = { role: 'USER', username: 'binh', fullName: 'Lê Bình', isNamedAccount: true };
  for (const [Form, props] of [[InventoryObservationForm, { item: { ...audit.items[0], inspectorName: 'Nguyễn An' } }],
    [InventoryExtraForm, { entry: { equipmentName: 'Quạt', inspectorName: 'Nguyễn An' } }]]) {
    const formFor = user => renderToStaticMarkup(createElement(Form, { ...props, user, inspectorNames: ['Phạm Hà'], onCancel() {}, onSave() {} }));
    assert.match(formFor(operator), /<input(?=[^>]*name="inspectorName")(?=[^>]*maxLength="200")(?=[^>]*required="")(?=[^>]*value="Nguyễn An")[^>]*>/i);
    assert.match(formFor(operator), /list="([^"]+)"[^>]*\/><datalist id="\1"><option value="Phạm Hà"/);
    assert.match(formFor(individual), /<input(?=[^>]*name="inspectorName")(?=[^>]*readOnly="")(?=[^>]*value="Lê Bình")[^>]*>/i);
    assert.doesNotMatch(formFor(individual), /<datalist/);
  }
  const newExtra = renderToStaticMarkup(createElement(InventoryExtraForm, { user: operator, inspectorNames: ['Phạm Hà'], onCancel() {}, onSave() {} }));
  assert.match(newExtra, /<input(?=[^>]*name="inspectorName")(?=[^>]*value="")[^>]*>/);
  assert.doesNotMatch(newExtra, /value="Phòng HCTH"/);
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
