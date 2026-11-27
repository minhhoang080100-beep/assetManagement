import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ExcelJS from 'exceljs';
import { inventory2024Batch, inventory2024File, parseInventory2024 } from './legacyInventory2024.js';

function sourceFixture() {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('CL');
  for (const range of ['G1:H2', 'I1:J2', 'O1:Q1']) sheet.mergeCells(range);
  const headers = { A1: 'Đơn vị', B1: 'Bộ Phận', G1: 'Theo sổ kế toán', G3: 'Số lượng',
    I1: 'Theo kiểm kê', I3: 'Số lượng', O2: 'Còn tốt 100%', P2: 'Kém phẩm chất', Q2: 'Mất phẩm chất' };
  for (const [cell, label] of Object.entries(headers)) sheet.getCell(cell).value = label;
  // 535 groups, 35 continuation rows, 972 on book and 955 physically counted.
  // Vary the group sizes to exercise both excess and missing quality readings.
  for (let group = 0; group < 535; group++) {
    let actual = 1;
    if (group < 10) actual = 4;
    if (group === 10) actual = 3;
    if (group === 11) actual = 5;
    if (group === 12) actual = 385;
    const detailCount = group < 11 ? 3 : group === 11 ? 2 : 0;
    for (let detail = 0; detail <= detailCount; detail++) {
      const row = sheet.addRow(['Cửa Lò', 'Kế toán tổng hợp', `Thiết bị ${group}`]);
      if (!detail) {
        row.getCell('G').value = actual + (group === 0 ? 17 : 0);
        row.getCell('I').value = actual;
      }
      if (detail === 0) row.getCell('Q').value = 0;
      else row.getCell('P').value = 0.7;
    }
  }
  return workbook;
}

test('merged headings, individual quality rows and unknowns survive parsing the 2024 layout', async () => {
  const workbook = sourceFixture();
  const { assets, receipt } = await parseInventory2024(await workbook.xlsx.writeBuffer());
  assert.equal(receipt.assetCount, 955);
  assert.equal(receipt.rowCount, 570);
  assert.equal(new Set(assets.map(a => a.code)).size, 955);
  assert.equal(assets[0].history[0].sourceId, `${inventory2024Batch}/4/1`);
  assert.match(assets[0].history[0].description, /Mất phẩm chất, 0% \(ô Q4\)/);
  assert.equal(assets[0].status, 'Kém phẩm chất');
  assert.equal(assets[0].condition, 0);
  assert.equal(assets[1].condition, 70);
  assert.equal(assets[1].price, null);
  assert.equal(assets[1].purchaseYear, undefined);
  const group = number => assets.filter(asset => asset.name === `Thiết bị ${number}`);
  assert.deepEqual(group(10).map(a => a.status), [null, null, null]);
  assert.deepEqual(group(11).map(a => a.condition), [0, 70, 70, null, null]);
  const sheet = workbook.getWorksheet('CL');
  sheet.getCell('I4').value = 0;
  await assert.rejects(parseInventory2024(await workbook.xlsx.writeBuffer()), /số lượng không khớp/);
});

const actualFile = new URL(`../../${inventory2024File}`, import.meta.url);
test('local source workbook matches the reconciled 2024 register', { skip: !existsSync(actualFile) }, async () => {
  const { assets, receipt } = await parseInventory2024(await readFile(actualFile));
  assert.equal(receipt.rows.at(-1).excelRow, 573);
  assert.equal(new Set(assets.map(asset => asset.department)).size, 41);
  assert.equal(assets.filter(a => a.status === 'Tốt').length, 18);
  assert.equal(assets.filter(a => a.history[0].description.includes('file: Mất phẩm chất')).length, 101);
  assert.equal(assets.filter(a => a.history[0].description.includes('file: Kém phẩm chất')).length, 814);
  assert.equal(assets.filter(a => a.condition === null && a.status === null).length, 22);
  assert.equal(assets.find(a => a.code === 'KK24-0040-001').condition, 0);
  assert.ok(assets.every(a => a.price === null && a.purchaseYear === undefined && a.status !== 'Thanh lý'));
});
