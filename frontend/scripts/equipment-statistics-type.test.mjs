import assert from 'node:assert/strict';
import test from 'node:test';
import { getEquipmentStatisticsType } from '../src/lib/equipmentStatisticsType.ts';

const classify = (name, typeCode = 'TB', options = {}) => getEquipmentStatisticsType({
  code: 'CNT-TB-VPC-001', name, assetProfile: { typeCode }, ...options,
});

test('counts a computer or printer once, including brands, accents and legacy profiles', () => {
  assert.equal(classify('Bộ máy tính bàn'), 'Máy tính');
  assert.equal(classify('Laptop'), 'Máy tính');
  assert.equal(classify('Máy tính (CPU)'), 'Máy tính');
  assert.equal(classify('May in laser van phong'), 'Máy in');
  assert.equal(classify('OptiPlex', 'MT'), 'Máy tính');
  assert.equal(classify('Canon LBP2900', undefined, {
    assetProfile: undefined, legacyCode: 'TEST-MI.22-123',
  }), 'Máy in');
});

test('counts the item rather than the machine it goes with', () => {
  assert.equal(classify('Màn hình máy tính', 'MT'), 'Màn hình');
  assert.equal(classify('Màn hình Camera', 'TV'), 'Màn hình');
  assert.equal(classify('Màn chiếu điện', 'MC'), 'Màn chiếu');
  assert.equal(classify('Màn hình và CPU'), 'Thiết bị khác');
  assert.equal(classify('Bàn phím máy tính'), 'Phụ kiện máy tính');
  assert.equal(classify('Bàn đặt máy in', 'MI'), 'Bàn');
  assert.equal(classify('Hộp mực cho máy in', 'MI'), 'Vật tư máy in');
  assert.equal(classify('Máy tính cầm tay Casio', 'MT'), 'Máy tính cầm tay');
  assert.equal(classify('Máy tính tiền', 'MT'), 'Máy tính tiền');
});

test('splits broad types without counting a set as multiple objects or guessing an unknown product', () => {
  assert.equal(classify('Ghế xếp Hòa Phát', 'NT'), 'Ghế');
  assert.equal(classify('Bàn ghế tre', 'NT'), 'Bộ bàn ghế');
  assert.equal(classify('Bộ bàn ghế tiếp khách', 'NT'), 'Bộ bàn ghế');
  assert.equal(classify('Tủ sắt tài liệu', 'NT'), 'Tủ');
  assert.equal(classify('Tủ lạnh mini'), 'Tủ lạnh');
  assert.equal(classify('Máy bơm nước'), 'Máy bơm nước');
  assert.equal(classify('2 micro và loa hội nghị'), 'Bộ âm thanh');
  assert.equal(classify('Quạt treo tường'), 'Quạt');
  assert.equal(classify('Điều hoà treo tường'), 'Điều hòa');
  assert.equal(classify('Màn 27 inch, CPU rời'), 'Thiết bị khác');
  assert.equal(classify('Gương treo', 'NT'), 'Nội thất khác');
  assert.equal(classify('ABC', 'NT'), 'Nội thất khác');
  assert.equal(classify('ABC', 'unknown'), 'Thiết bị khác');
});
