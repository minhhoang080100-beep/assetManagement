import assert from 'node:assert/strict';
import { test } from 'node:test';
import ExcelJS from 'exceljs';
import { createServer } from 'vite';

test('signed Excel distinguishes company exclusions from selected scope and preserves identity follow-ups', async t => {
  const vite = await createServer({ envDir: false, server: { middlewareMode: true, ws: false, watch: null } });
  t.after(() => vite.close());
  const { appendCampaignCloseSheet } = await vite.ssrLoadModule('/src/lib/inventoryCampaignExport.ts');
  const base = { title: 'Kiểm kê', period: '2026', openedAt: '2026-12-01T02:00:00Z', closedAt: '2026-12-08T02:00:00Z',
    closedBy: 'HCTH', rooms: [{ department: 'Cửa Lò', location: 'Kho A', reportId: 'BB01', visitedBy: 'HCTH', visitedAt: '2026-12-06T02:00:00Z' }],
    followups: [
      { department: 'Cửa Lò', subject: 'Máy A · thiếu mã PC-A', owner: 'Đầu mối A', dueDate: '2026-12-11' },
      { department: 'Cửa Lò', subject: 'Máy B · ngoài sổ', owner: 'Đầu mối B', dueDate: '2026-12-12',
        resolution: 'Đã đối chiếu giấy bàn giao BB02', resolvedAt: '2026-12-09T03:00:00Z', resolvedBy: 'HCTH' },
    ] };
  async function contents(campaign) {
    const wb = new ExcelJS.Workbook();
    appendCampaignCloseSheet(wb, campaign);
    const restored = new ExcelJS.Workbook();
    await restored.xlsx.load(await wb.xlsx.writeBuffer());
    return restored.getWorksheet('Chốt kỳ').getSheetValues().filter(Boolean).map(row => row.slice(1));
  }
  const rows = await contents({ ...base, scope: 'company', coverage: {
    departments: ['Cửa Lò', 'Bến Thủy'], locations: [{ id: 'BT-KHO', label: 'Kho Bến Thủy' }], roomListReference: 'Danh sách phòng, kho số 12',
    exclusions: [{ kind: 'department', key: 'Bến Thủy', reason: 'Kiểm riêng ngày 15/12' },
      { kind: 'location', key: 'BT-KHO', reason: 'Kho niêm phong' }] } });
  assert.ok(rows.some(r => r.includes('Toàn Công ty, có loại trừ')));
  assert.ok(rows.some(r => r.includes('Bến Thủy') && r.includes('Kiểm riêng ngày 15/12')));
  assert.ok(rows.some(r => r.includes('Kho Bến Thủy') && r.includes('Kho niêm phong')));
  assert.ok(rows.some(r => r.includes('Danh sách phòng, kho số 12')));
  for (const task of base.followups) assert.ok(rows.some(r => r.includes(task.subject) && r.includes(task.owner) && r.includes(task.dueDate)));
  assert.ok(rows.some(r => r.includes(base.followups[1].resolution)));
  assert.ok((await contents(base)).some(r => r.includes('Theo các đơn vị và vị trí đã chọn')));
});

test('CL workbook reconciles quantity evidence once and retains department, unit and period boundaries', async t => {
  const vite = await createServer({ envDir: false, server: { middlewareMode: true, ws: false, watch: null } });
  t.after(() => vite.close());
  const { inventoryClWorkbook, inventoryClRows, inventoryClInspectorNames } = await vite.ssrLoadModule('/src/lib/inventoryClWorkbook.ts');
  const department = 'Cửa Lò - Kho';
  const item = (equipmentCode, equipmentName, extra = {}) => ({ equipmentCode, equipmentName, department, ...extra });
  const audit = { _id: 'mock-a', title: 'Kiểm kê kho', period: '2026', status: 'Hoàn tất', department,
    createdAt: '2026-12-01', completedDate: '2026-12-07', inventoryMode: 'quantity',
    items: [item('A1', 'Ghế', {presence: 'found', inspectorName:'Tên của lần kiểm trước', note:'Ghi chú lần kiểm cũ'}), item('A2', 'Ghế'),
      item('B1', 'Điều hòa'), item('C1', 'Quạt')],
    productGroups: [
      { key: 'a', equipmentCodes: ['A1', 'A2'], name: 'Ghế', department,
        count: { actualQuantity: 1, inspectorName: 'Người đếm A' }, individualFound: 0, individualMissing: 0 },
      { key: 'b', equipmentCodes: ['B1'], name: 'Điều hòa', department,
        count: { actualQuantity: 0, inspectorName: 'Người đếm B' }, individualFound: 0, individualMissing: 0 },
      { key: 'c', equipmentCodes: ['C1'], name: 'Quạt', department,
        count: { actualQuantity: 2, inspectorName: 'Người đếm B' }, individualFound: 0, individualMissing: 0 },
    ],
    extras: [{ _id: 'e1', equipmentName: 'Quạt bổ sung', actualQuantity: 2, unit: 'cái', note: 'Kệ số 1' },
      { _id: 'e2', equipmentName: 'Kìm', unit: 'bộ', note: 'Bàn trực' }],
    quantityLines: [
      { reference: 'S-01', name: 'Ghế', unit: 'cái', bookQuantity: 4, confirmed: true, actualQuantity: 1,
        equipmentCodes: ['A1', 'A2'], extraIds: [], inspectorName: 'Người xác nhận' },
      { reference: 'S-02', name: 'Vật tư', unit: 'cái', bookQuantity: 0, confirmed: true, actualQuantity: 2,
        equipmentCodes: [], extraIds: ['e1'] },
      { reference: 'S-03', name: 'Lô bàn', unit: 'bộ', bookQuantity: 0, confirmed: true, actualQuantity: 0, equipmentCodes: [], extraIds: [] },
    ] };
  const rows = inventoryClRows(audit);
  assert.deepEqual(inventoryClInspectorNames(audit), ['Người đếm A', 'Người đếm B', 'Người xác nhận']);
  assert.deepEqual(rows.map(row => [row.name, row.book, row.actual, row.surplus, row.shortage]), [
    ['Ghế', 4, 1, 0, 3], ['Vật tư', 0, 2, 2, 0], ['Lô bàn', 0, 0, 0, 0],
    ['Điều hòa', null, 0, null, null], ['Quạt', null, 2, null, null], ['Kìm', null, 1, null, null],
  ]);
  assert.equal(rows[5].note, 'Ngoài sổ · Bàn trực');
  const chairs = { ...audit.productGroups[0], specs: 'Ghế gấp',
    count: { ...audit.productGroups[0].count, unit: 'cái', note: 'Đã chuyển 1 chiếc' } };
  const linked = { ...audit, productGroups: [chairs, ...audit.productGroups.slice(1)],
    quantityLines: [{ ...audit.quantityLines[0], unit: '', note: 'Đã đối chiếu' }] };
  const linkedChair = inventoryClRows(linked)[0];
  assert.equal(linkedChair.note, 'Đã đối chiếu\nĐã chuyển 1 chiếc');
  assert.equal(linkedChair.specs, 'Ghế gấp');
  assert.equal(linkedChair.unit, 'cái');
  const mixed = inventoryClRows({ ...linked, quantityLines: [{...linked.quantityLines[0], extraIds: ['e2']}] })[0];
  assert.equal(mixed.specs, undefined);
  assert.equal(mixed.unit, '');
  assert.equal(mixed.note, 'Đã đối chiếu\nGhế · Ghế gấp: Đã chuyển 1 chiếc\nKìm: Bàn trực');
  assert.equal(inventoryClRows({ ...audit, quantityLines: [{...audit.quantityLines[0], confirmed: false}] })[0].actual, null);
  const legacy = { _id: 'mock-b', title: 'Kiểm kho A', period: ' 2026 ', status: 'Hoàn tất', department: 'Bến Thủy - Kho',
    items: [item('OLD01', '=Tên theo sổ', { department: 'Bến Thủy - Kho', actualStatus: 'Tốt', condition: 100 }),
      item('OLD02', 'Đèn', { department: 'Bến Thủy - Văn phòng', presence: 'missing' })],
  };
  assert.deepEqual(inventoryClRows(legacy).map(row => row.actual), [null, 0]);
  const copy = new ExcelJS.Workbook();
  await copy.xlsx.load(await (await inventoryClWorkbook([audit, legacy])).xlsx.writeBuffer());
  assert.deepEqual(copy.worksheets.map(sheet => sheet.name), ['CL']);
  const sheet = copy.getWorksheet('CL');
  const findRow = (column, value, start = 1) => {
    for (let n = start; n <= sheet.rowCount; n++) if (sheet.getCell(column + n).value === value) return n;
    assert.fail('Expected ' + value + ' in ' + column);
  };
  const first = findRow('B', 'Ghế');
  const zero = findRow('B', 'Lô bàn');
  const empty = findRow('B', 'Điều hòa');
  assert.equal(sheet.getCell('B1').master.address, 'A1');
  assert.equal(sheet.getCell('A2').value, 'BIÊN BẢN KIỂM KÊ THIẾT BỊ VĂN PHÒNG');
  assert.ok(findRow('S', 'Ghi chú'));
  assert.ok(findRow('R', 'Người dùng'));
  assert.ok(findRow('S', 'Ngoài sổ · Bàn trực'));
  for (const column of ['C', 'E', 'G', 'I', 'K', 'M', 'N', 'O', 'P', 'Q', 'R']) {
    assert.equal(sheet.getColumn(column).hidden, true);
    assert.equal(sheet.getCell(column + first).value, null);
  }
  assert.equal(sheet.getCell('F' + zero).value, 0);
  assert.equal(sheet.getCell('H' + zero).value, 0);
  assert.equal(sheet.getCell('F' + empty).value, null);
  assert.equal(sheet.getCell('H' + empty).value, 0);
  assert.equal(sheet.getCell('L' + first).result, 3);
  assert.equal(sheet.getCell('J' + first).result, 0);
  assert.match(sheet.getCell('L' + empty).formula, /IF\(COUNT\(F\d+,H\d+\)=2,/);
  const subtotal = findRow('B', 'Cộng (cái)');
  assert.equal(sheet.getCell('F' + subtotal).result, 4);
  assert.equal(sheet.getCell('H' + subtotal).result, 3);
  assert.equal(sheet.getCell('J' + subtotal).result, 2);
  assert.equal(sheet.getCell('L' + subtotal).result, 3);
  assert.equal(sheet.getCell('F' + findRow('B', 'Cộng (chưa ghi đơn vị tính)')).value, null);
  assert.ok(findRow('A', 'Kiểm kê bộ phận: Bến Thủy - Văn phòng') > findRow('A', 'Kiểm kê bộ phận: Bến Thủy - Kho'));
  assert.equal(sheet.getCell('B' + findRow('B', '=Tên theo sổ')).type, ExcelJS.ValueType.String);
  assert.ok(findRow('A', 'Các thành phần tham gia cùng ký'));
  const single = await inventoryClWorkbook(audit);
  assert.ok(single.getWorksheet('CL'));
  const fieldReport = {...audit, fieldWorkflow:true, fieldObservations:[{equipmentName:'Máy phòng bên',location:'Kho B',evidence:'Serial XYZ',
    status:'matched',checkedBy:'HCTH',checkedAt:'2026-12-07',targetCode:'MT-01'}]};
  const newCopy = new ExcelJS.Workbook();
  await newCopy.xlsx.load(await (await inventoryClWorkbook(fieldReport)).xlsx.writeBuffer());
  assert.deepEqual(newCopy.worksheets.map(s=>s.name),['CL','Đối chiếu hiện trường']);
  assert.equal(newCopy.worksheets[1].getCell('C2').value,'Máy phòng bên');
  assert.deepEqual(inventoryClRows(fieldReport),rows);
  const pc = item('MT-01', 'Máy phòng bên', {presence:'found'});
  await assert.rejects(inventoryClWorkbook([{...audit,items:[pc]},{...legacy,items:[pc]}]), /nhiều bộ phận/);
  const selectedOne = new ExcelJS.Workbook();
  await selectedOne.xlsx.load(await (await inventoryClWorkbook([audit])).xlsx.writeBuffer());
  const selectedSheet = selectedOne.getWorksheet('CL');
  assert.deepEqual(selectedSheet.getColumn('A').values.filter(value => typeof value === 'string' && value.startsWith('Kiểm kê bộ phận:')),
    ['Kiểm kê bộ phận: ' + department]);
  assert.ok(selectedSheet.getColumn('B').values.includes('Điều hòa'));
  const note = 'Bổ sung số đếm tại hiện trường. '.repeat(57).trim();
  const long = await inventoryClWorkbook({ ...audit, items: [], productGroups: [], extras: [],
    quantityLines: [{ ...audit.quantityLines[0], equipmentCodes: [], note }] });
  const longSheet = long.getWorksheet('CL');
  const ranges = [];
  longSheet.eachRow(row => { if (row.getCell('S').type === ExcelJS.ValueType.String && row.getCell('S').value !== 'Ghi chú') ranges.push(row); });
  assert.ok(ranges.length > 1);
  assert.equal(ranges.map(row => row.getCell('S').value).join(''), note);
  assert.equal(ranges[1].getCell('A').value, null);
  assert.equal(ranges[1].getCell('H').value, null);
  await assert.rejects(inventoryClWorkbook([]), /đã chốt/);
  await assert.rejects(inventoryClWorkbook([audit, audit]), /một lần/);
  await assert.rejects(inventoryClWorkbook([audit, { ...legacy, period: '2025' }]), /cùng kỳ/);
  await assert.rejects(inventoryClWorkbook({ ...audit, status: 'Đang kiểm kê' }), /đã chốt/);
});
