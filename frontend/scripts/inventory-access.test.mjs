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
  const { exactInventoryCodes, matchesInventoryTag } = await vite.ssrLoadModule('/src/lib/inventoryDeviceNames.ts');
  const tags = ['GHE-1', 'GHE-10', 'ghe-1'].map(equipmentCode => ({ equipmentCode }));
  const imported = { equipmentCode: 'CNT-TB-CL-AT-001', importedCode: 'Sổ cũ 01' };
  tags.push(imported);
  assert.deepEqual([...exactInventoryCodes(tags, ' GHE-1 ')], ['GHE-1']);
  assert.deepEqual([...exactInventoryCodes(tags, 'ghe-1')], ['ghe-1']);
  assert.deepEqual([...exactInventoryCodes(tags, 'https://port.test/equipment/GHE-1')], ['GHE-1']);
  assert.deepEqual([...exactInventoryCodes(tags, 'Ghe-1')], ['GHE-1', 'ghe-1']);
  assert.equal(exactInventoryCodes(tags, '').size, 0);
  assert.deepEqual([...exactInventoryCodes(tags, 'https://port.test/equipment/' + encodeURIComponent('SỔ CŨ 01'))], [imported.equipmentCode]);
  assert.equal(matchesInventoryTag(imported, 'sổ cũ 01'), true);
  assert.equal(matchesInventoryTag(tags[0], 'ghe-1'), false);
  const { default: CounterForm } = await vite.ssrLoadModule('/src/components/InventoryCounterForm.tsx');
  const { InventoryProductCountForm, InventoryExtraForm } = await vite.ssrLoadModule('/src/components/InventoryCountForms.tsx');
  const { default: TopNav } = await vite.ssrLoadModule('/src/components/TopNav.tsx');
  const single = { key: 'device', name: 'Máy đo', department: 'Kho', equipmentCodes: ['TB1'], individualFound: 1, individualMissing: 0 };
  const audit = {
    inventoryMode: 'quantity', productGroups: [single],
    _id: 'A1', title: 'Kiểm kê', period: '2026', department: 'Kho', status: 'Đang kiểm kê', createdAt: '2026-11-25',
    items: [{ equipmentCode: 'TB1', equipmentName: 'Máy đo', department: 'Kho', presence: 'found' }],
  };
  const { default: PeriodExport } = await vite.ssrLoadModule('/src/components/InventoryPeriodExport.tsx');
  const { clExportFilename } = await vite.ssrLoadModule('/src/lib/inventoryExport.ts');
  const completed = { ...audit, _id: 'A2', title: 'Kiểm kê đã chốt', status: 'Hoàn tất', completedDate: '2026-12-07' };
  const exportPanel = audits => renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
    createElement(PeriodExport, { audits })));
  assert.match(exportPanel([audit]), /Chưa có biên bản đã chốt/);
  const unselected = exportPanel([audit, completed]);
  assert.equal(unselected.match(/type="checkbox"/g)?.length, 1);
  assert.match(unselected, /Kho · Kiểm kê đã chốt/);
  assert.doesNotMatch(unselected, /<input[^>]*(?:checked=""|disabled="")/);
  assert.match(unselected, /<button[^>]*disabled=""/);
  assert.equal(clExportFilename([completed]), 'Kiểm kê - 2026 - Kho - CL.xlsx');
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
  assert.doesNotMatch(reader, /Ghi số lượng cho|Phân công người kiểm đếm|Chốt biên bản/);
  const hybrid = {fieldWorkflow:true, items:[{...audit.items[0], countPolicy:'individual'}], productGroups:[{...single,countPolicy:'individual'}]};
  assert.match(render('HCTH', hybrid),/Quét hoặc xác nhận từng máy/);
  assert.doesNotMatch(render('HCTH', hybrid),/Ghi số lượng cho Máy đo/);
  assert.doesNotMatch(render('USER', hybrid),/Quét hoặc xác nhận từng máy/);
  const counter = render('USER', { canRecord: true });
  assert.match(counter, /Ghi số lượng cho Máy đo/);
  assert.doesNotMatch(counter, /TB1/);
  assert.match(counter, /Ghi tài sản ngoài sổ/);
  assert.doesNotMatch(counter, /Phân công người kiểm đếm|Chốt biên bản/);
  assert.doesNotMatch(render('USER', { canRecord: true }, false), /Ghi số lượng cho/);

  const recorded = render('USER', {
    status: 'Hoàn tất', inventoryMode: undefined, productGroups: [],
    items: [{ ...audit.items[0], checkedByName: 'Nhân viên nhập liệu', checkedBy: 'nv_nhap', inspectorName: 'Nguyễn An' },
      { ...audit.items[0], equipmentCode: 'TB2', presence: 'missing', checkedBy: 'tai_khoan_cu' }],
    extras: [{ _id: 'e1', equipmentName: 'Quạt', equipmentCode: 'TEM-QUAT-001', inspectorName: 'Lê Bình', checkedBy: 'hcth', checkedAt: '2026-12-07' }],
  });
  assert.match(recorded, /Người kiểm kê: Nguyễn An/);
  assert.match(recorded, /Người kiểm kê: Lê Bình/);
  assert.doesNotMatch(recorded, /TB1|TB2|TEM-QUAT-001/);
  assert.match(recorded, /Người kiểm kê: Chưa ghi nhận họ tên/);
  assert.match(recorded, /Ghi nhận trên hệ thống: Nhân viên nhập liệu \(nv_nhap\)/);
  assert.doesNotMatch(recorded, /Người kiểm kê: (tai_khoan_cu|Nhân viên nhập liệu|hcth)/);
  const archivedQuality = { ...audit.items[0], actualStatus: 'Tốt', condition: 80 };
  assert.match(render('USER', { status: 'Hoàn tất', inventoryMode: undefined, items: [archivedQuality], productGroups: [] }), /Tình trạng ghi nhận: Tốt · 80%/);
  assert.doesNotMatch(render('USER', { items: [archivedQuality], productGroups: [] }), /Tình trạng ghi nhận|80%/);

  const operator = { role: 'HCTH', username: 'hcth', fullName: 'Phòng HCTH' };
  const individual = { role: 'USER', username: 'binh', fullName: 'Lê Bình', isNamedAccount: true };
  const productForm = renderToStaticMarkup(createElement(InventoryProductCountForm, {
    group: { ...single, count: { actualQuantity: 0, unit: 'Bộ', inspectorName: 'Nguyễn An' } }, onCancel() {}, onSave() {},
  }));
  const extraForm = user => renderToStaticMarkup(createElement(InventoryExtraForm, {
    entry: { equipmentName: 'Quạt', inspectorName: 'Nguyễn An' }, user, inspectorNames: ['Phạm Hà'], onCancel() {}, onSave() {},
  }));
  for (const form of [productForm, extraForm(operator)]) {
    assert.doesNotMatch(form, /name="(?:condition|actualStatus|recommendation)"|Chất lượng thực tế/);
    assert.doesNotMatch(form, /name="unit"|Đơn vị tính/);
    assert.match(form, /<input(?=[^>]*name="actualQuantity")(?=[^>]*type="number")(?=[^>]*required="")[^>]*>/i);
  }
  assert.doesNotMatch(productForm, /Bộ|inspectorName|Họ tên người kiểm kê|Nguyễn An/);
  assert.match(extraForm(operator), /<input(?=[^>]*name="inspectorName")(?=[^>]*maxLength="200")(?=[^>]*required="")(?=[^>]*value="Nguyễn An")[^>]*>/i);
  assert.match(extraForm(operator), /list="([^"]+)"[^>]*\/><datalist id="\1"><option value="Phạm Hà"/);
  assert.match(extraForm(individual), /<input(?=[^>]*name="inspectorName")(?=[^>]*readOnly="")(?=[^>]*value="Lê Bình")[^>]*>/i);
  assert.doesNotMatch(extraForm(individual), /<datalist/);
  const newExtra = renderToStaticMarkup(createElement(InventoryExtraForm, { user: operator, inspectorNames: ['Phạm Hà'], onCancel() {}, onSave() {} }));
  assert.match(newExtra, /<input(?=[^>]*name="inspectorName")(?=[^>]*value="")[^>]*>/);
  assert.doesNotMatch(newExtra, /value="Phòng HCTH"/);
  const admin = render('ADMIN');
  assert.doesNotMatch(admin, /Ghi số lượng cho|Phân công người kiểm đếm|Chốt biên bản/);
  const chairs = Array.from({ length: 59 }, (_, i) => ({
    equipmentCode: 'GHE-' + (i + 1), equipmentName: 'Ghế xếp Hòa Phát', department: 'Kho', presence: 'unchecked',
  }));
  const chairGroup = { key: 'chairs', name: 'Ghế xếp Hòa Phát', department: 'Kho', equipmentCodes: chairs.map(chair => chair.equipmentCode),
    individualFound: 0, individualMissing: 0 };
  const chairAudit = { items: [...audit.items, ...chairs], productGroups: [single, chairGroup] };
  const initialChairPage = render('HCTH', chairAudit);
  assert.match(initialChairPage, /2 dòng sản phẩm · 60 tài sản · Còn 1 dòng cần kiểm/);
  assert.match(initialChairPage, /Ghi số lượng cho Ghế xếp Hòa Phát/);
  assert.match(initialChairPage, /aria-expanded="false"[^>]*>Xem 59 thiết bị/);
  assert.doesNotMatch(initialChairPage, /GHE-1|Trang 1\/3/);
  assert.match(initialChairPage, /<button[^>]*disabled=""[^>]*>Chốt biên bản/);
  assert.doesNotMatch(render('USER', chairAudit), /Ghi số lượng cho Ghế/);
  assert.match(render('USER', { ...chairAudit, canRecord: true }), /Ghi số lượng cho Ghế/);
  const countedChairs = { ...chairAudit, productGroups: [single, { ...chairGroup, count: { actualQuantity: 0, inspectorName: 'Phạm Hà' } }] };
  const countedChairPage = render('HCTH', countedChairs);
  assert.match(countedChairPage, /2 dòng sản phẩm · 60 tài sản · Còn 0 dòng cần kiểm/);
  assert.match(countedChairPage, /Thực kiểm: <b>0<\/b>/);
  assert.match(countedChairPage, /Chưa có số sổ/);
  assert.doesNotMatch(countedChairPage, /Thiếu 59|Thừa 59/);
  assert.match(countedChairPage, /Người kiểm kê: Phạm Hà/);
  assert.doesNotMatch(countedChairPage, /<button[^>]*disabled=""[^>]*>Chốt biên bản/);
  const unnamedCount = render('HCTH', {
    items: [{ ...audit.items[0], inspectorName: 'Người đếm lần trước' }],
    productGroups: [{ ...single, count: { actualQuantity: 0, checkedByName: 'Tài khoản ghi nhận' } }],
    missingInspectors: [],
  });
  assert.match(unnamedCount, /Thực kiểm: <b>0<\/b>/);
  assert.match(unnamedCount, />Chốt biên bản</);
  assert.doesNotMatch(unnamedCount, /Người đếm lần trước|Người kiểm kê: Tài khoản ghi nhận|Bổ sung họ tên|<button[^>]*disabled=""[^>]*>Chốt biên bản/);
  const missingName = { ...countedChairs, missingInspectors: [{ kind: 'item', key: 'GHE-1', label: 'Mã GHE-1' }] };
  const blockedClose = render('HCTH', missingName);
  assert.match(blockedClose, /Còn 0 dòng cần kiểm/);
  assert.match(blockedClose, /Cần bổ sung họ tên người trực tiếp kiểm kê cho 1 kết quả trước khi chốt/);
  assert.match(blockedClose, />Ghế xếp Hòa Phát \(dòng 1\)</);
  assert.doesNotMatch(blockedClose, /GHE-1/);
  assert.match(blockedClose, />Bổ sung họ tên</);
  assert.match(blockedClose, /<button[^>]*disabled=""[^>]*>Chốt biên bản/);
  assert.doesNotMatch(render('USER', { ...missingName, canRecord: true }), />Bổ sung họ tên</);
  assert.doesNotMatch(render('HCTH', { ...missingName, status: 'Hoàn tất' }), />Bổ sung họ tên</);
  assert.doesNotMatch(render('HCTH', { ...countedChairs, status: 'Hoàn tất' }), /Ghi số lượng cho Ghế/);
  const partialChairs = render('HCTH', { ...chairAudit, productGroups: [single, { ...chairGroup, individualFound: 1 }] });
  assert.match(partialChairs, /Thực kiểm: <b>Đang kiểm<\/b>/);
  assert.doesNotMatch(partialChairs, /Ít hơn danh mục/);
  const hcth = render('HCTH');
  assert.match(hcth, /Ghi số lượng cho Máy đo/);
  assert.match(hcth, /Phân công người kiểm đếm/);
  assert.match(hcth, /Chốt biên bản/);
  for (const role of ['USER', 'HCTH']) {
    const closed = render(role, { status: 'Hoàn tất', canRecord: true });
    assert.doesNotMatch(closed, /Ghi số lượng cho|Phân công người kiểm đếm|Chốt biên bản/);
    assert.match(closed, /In biên bản để ký/);
  }
  const line = {
    _id: 'd1', reference: 'SỔ-01', name: 'Máy đo', unit: 'cái', mode: 'coded',
    bookQuantity: null, actualQuantity: 0, equipmentCodes: ['TB1'], extraIds: [],
    countReady: true, confirmed: false, surplus: null, shortage: null, inspectorName: 'Trần Minh',
  };
  const ledger = { creationScope: 'department', quantityLines: [line] };
  const writable = render('HCTH', ledger);
  assert.match(writable, /<th[^>]*>ĐVT<\/th>/);
  const unitlessLedger = render('HCTH', { ...ledger, quantityLines: [{ ...line, unit: undefined }] });
  assert.doesNotMatch(unitlessLedger, /<th[^>]*>ĐVT<\/th>|Tổng theo đơn vị tính/);
  assert.match(unitlessLedger, /Cần xác nhận thực kiểm 1 dòng sổ/);
  assert.match(writable, /Thêm dòng sổ/);
  assert.match(writable, /Nhập sổ từ Excel/);
  assert.match(writable, /Ghi thực kiểm cho SỔ-01/);
  assert.match(writable, /Bỏ dòng sổ SỔ-01/);
  assert.match(writable, /Cần xác nhận thực kiểm 1 dòng sổ/);
  assert.match(writable, /<button[^>]*disabled=""[^>]*>Chốt biên bản/);
  assert.match(writable, /<td[^>]*>—<\/td><td[^>]*>0<\/td><td[^>]*>—<\/td><td[^>]*>—<\/td>/);
  const singleZeroCount = { ...single, count: { actualQuantity: 0, inspectorName: 'Trần Minh' } };
  const uncountedForm = renderToStaticMarkup(createElement(InventoryProductCountForm, { group: single,
    onSave() {}, onCancel() {} }));
  assert.match(uncountedForm, /<input(?=[^>]*name="actualQuantity")(?=[^>]*min="0")(?=[^>]*value="")[^>]*>/);
  assert.doesNotMatch(uncountedForm, /name="unit"|Đơn vị tính/);
  const countedSingle = render('HCTH', { productGroups: [singleZeroCount] });
  assert.match(countedSingle, /Thực kiểm: <b>0<\/b>/);
  assert.doesNotMatch(countedSingle, /<button[^>]*disabled=""[^>]*>Chốt biên bản/);
  const countedAgainstBooks = render('HCTH', { ...ledger, productGroups: [singleZeroCount], quantityLines: [{ ...line, bookQuantity: 4, confirmed: true, shortage: 4 }] });
  assert.match(countedAgainstBooks, /Theo sổ kế toán: <b>4<\/b>/);
  assert.match(countedAgainstBooks, /Thiếu 4 so với sổ/);
  const inconsistentUnits = render('HCTH', { ...ledger,
    productGroups: [{ ...singleZeroCount, count: { ...singleZeroCount.count, unit: 'Bộ' } }],
    quantityLines: [{ ...line, unit: 'Cái', bookQuantity: 4, confirmed: false, countReady: false, actualQuantity: null, unitConflict: true }] });
  assert.match(inconsistentUnits, /Hãy kiểm đếm lại và lưu số lượng/);
  assert.match(inconsistentUnits, /Cần đối chiếu đơn vị tính/);
  assert.doesNotMatch(inconsistentUnits, /Thiếu 4 so với sổ/);
  assert.match(inconsistentUnits, /<button[^>]*disabled=""[^>]*>Chốt biên bản/);
  const sharedLine = render('HCTH', { ...ledger, productGroups: [singleZeroCount], quantityLines: [{ ...line, bookQuantity: 4, confirmed: true, extraIds: ['e1'] }] });
  assert.match(sharedLine, /Xem dòng sổ liên kết/);
  assert.doesNotMatch(sharedLine, /Thiếu 4 so với sổ/);
  const confirmed = render('HCTH', { ...ledger, quantityLines: [{ ...line, confirmed: true }] });
  assert.match(confirmed, /Đã kiểm · chưa có số sổ/);
  assert.doesNotMatch(confirmed, /<button[^>]*disabled=""[^>]*>Chốt biên bản/);
  const assignedLedger = render('USER', { ...ledger, canRecord: true });
  assert.match(assignedLedger, /Ghi thực kiểm cho SỔ-01/);
  assert.doesNotMatch(assignedLedger, /Thêm dòng sổ|Nhập sổ từ Excel|Sửa dòng sổ SỔ-01|Bỏ dòng sổ SỔ-01/);
  assert.doesNotMatch(render('USER', ledger), /Ghi thực kiểm cho SỔ-01/);
  assert.doesNotMatch(render('HCTH', { ...ledger, status: 'Hoàn tất' }), /Thêm dòng sổ|Ghi thực kiểm cho SỔ-01/);
  assert.doesNotMatch(render('HCTH', { ...ledger, creationScope: 'selection' }), /Nhập sổ từ Excel/);
  assert.doesNotMatch(render('HCTH', { ...ledger, department: 'Đơn vị khác' }), /Thêm dòng sổ|Ghi thực kiểm cho SỔ-01/);
  assert.doesNotMatch(render('HCTH', { ...ledger, creationScope: undefined }), /Thêm dòng sổ|Ghi thực kiểm cho SỔ-01/);

  const { InventoryQuantityDefinitionForm, InventoryQuantityCountForm } = await vite.ssrLoadModule('/src/components/InventoryQuantityForms.tsx');
  const renderCount = (changes, user = operator) => renderToStaticMarkup(createElement(InventoryQuantityCountForm,
    { line: { ...line, ...changes }, user, inspectorNames: [], disabled: false, onCancel() {}, onSave() {} }));
  assert.doesNotMatch(renderCount({}), /name="countedQuantity"/);
  const disabledConfirmation = /<input(?=[^>]*name="confirmed")(?=[^>]*disabled="")[^>]*>/;
  assert.match(renderCount({ countReady: false }), disabledConfirmation);
  assert.doesNotMatch(renderCount({}), disabledConfirmation);
  assert.match(renderCount({ mode: 'bulk', countedQuantity: 0 }), /<input(?=[^>]*name="countedQuantity")(?=[^>]*value="0")[^>]*>/);
  assert.match(renderCount({}), /<input(?=[^>]*name="inspectorName")(?=[^>]*required="")[^>]*>/i);
  assert.match(renderCount({}, individual), /<input(?=[^>]*name="inspectorName")(?=[^>]*readOnly="")(?=[^>]*value="Lê Bình")[^>]*>/i);
  const caseSensitive = { ...audit, ...ledger, items: [audit.items[0], { ...audit.items[0], equipmentCode: 'tb1', equipmentName: 'Tài sản thứ hai' }] };
  const definition = (a, existing) => renderToStaticMarkup(createElement(InventoryQuantityDefinitionForm, {
    audit: a, line: existing, disabled: false, onCancel() {}, onSave() {},
  }));
  for (const form of [definition(caseSensitive), definition(caseSensitive, line), renderCount({}), renderCount({ mode: 'bulk' })]) {
    assert.doesNotMatch(form, /name="unit"|Đơn vị tính/);
  }
  assert.match(definition(caseSensitive), /Tài sản thứ hai/);
  assert.doesNotMatch(definition(caseSensitive), /Máy đo|tb1/i);
  assert.match(definition(caseSensitive, line), /<input type="checkbox" checked=""\/>Máy đo/);
  assert.match(definition(caseSensitive, line), /<input type="checkbox"\/>Tài sản thứ hai/);
  assert.doesNotMatch(definition(caseSensitive, line), /tb1/i);
  assert.match(definition(chairAudit), /Chọn cả nhóm Ghế xếp Hòa Phát \(59 tài sản\)/);
  assert.match(definition(chairAudit), /Chọn từng tài sản \(0 đã chọn\)/);
  assert.match(definition(countedChairs), /Liên kết cả nhóm để dùng số thực kiểm 0/);
  assert.doesNotMatch(definition(countedChairs), /Chọn từng tài sản/);
  assert.doesNotMatch(definition({ ...caseSensitive, creationScope: 'selection' }), /value="bulk"/);
  const client = new QueryClient();
  const person = { _id: 'u1', username: 'fixture', fullName: 'Nhân viên', department: 'Kho', identityVersion: 2 };
  client.setQueryData(['inventory-counter-candidates'], [person]);
  const form = renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(CounterForm, { assigned: [{ ...person, userId: person._id, identityVersion: 0 }], busy: false, outdated: false })));
  assert.match(form, /Xác nhận lại Nhân viên/);
  assert.match(form, /Lý do hoặc căn cứ thay đổi phân công \(bắt buộc\)/);
  assert.match(form, /<textarea[^>]+required=""/);
});
