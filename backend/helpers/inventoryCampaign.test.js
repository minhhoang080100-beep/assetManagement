import assert from 'node:assert/strict';
import test from 'node:test';
import { campaignExceptions } from './inventoryCampaign.js';
import { inventoryProductGroups } from './inventoryProductGroups.js';
import { quantityLineViews, validateLedger } from './inventoryQuantities.js';

const department = 'Phòng Điều độ';
test('historic matched sightings identify contradictory rooms without adding another physical unit', () => {
  const target = { _id: 'a', department: 'Phòng A', items: [{ equipmentCode: 'M-1', equipmentName: 'Máy in',
    department: 'Phòng A', countPolicy: 'individual', presence: 'found', observedLocation: 'Phòng A' }] };
  const borrower = { _id: 'b', department: 'Phòng B', items: [], fieldObservations: [
    { status: 'matched', targetReport: 'a', targetCode: 'M-1', location: 'Phòng B' },
  ] };
  const { issues, duplicateCode } = campaignExceptions([target, borrower]);
  assert.equal(duplicateCode, undefined);
  assert.match(issues.find(issue => issue.key === 'a/location/M-1').subject, /Phòng A.*Phòng B/);
  Object.assign(target.items[0], { identificationMethod: 'reconciled', observedLocation: 'Phòng B', observedDepartment: 'Phòng B' });
  assert.ok(!campaignExceptions([target, borrower]).issues.some(issue => issue.key === 'a/location/M-1'));
});

const recorded = { checkedBy: 'nguoi-kiem', checkedAt: new Date('2026-12-10T03:00:00Z') };

function report(items, extras = []) {
  return {
    _id: 'report1', department, status: 'Hoàn tất', inventoryMode: 'quantity', items, extras,
    quantityLines: [{ _id: 'ledger1', reference: 'G12', name: items[0].equipmentName, mode: 'coded',
      bookQuantity: items.length, confirmed: true, equipmentCodes: items.map(item => item.equipmentCode),
      extraIds: extras.map(extra => extra._id) }],
  };
}

test('a missing computer and a different computer found on the same balanced ledger require separate follow-ups', () => {
  const item = { department, countPolicy: 'individual', equipmentName: 'Máy tính', equipmentCode: 'PC-A',
    presence: 'missing', identificationMethod: 'missing', observedLocation: 'Phòng A', note: 'Đã kiểm các bàn', ...recorded };
  const extra = { _id: 'extra1', equipmentName: 'Máy tính', equipmentCode: 'PC-B', actualQuantity: 1, ...recorded };
  const signed = report([item], [extra]);
  signed.fieldObservations = [{ status: 'extra', extraId: 'extra1', location: 'Phòng B' }];
  validateLedger(signed, signed.quantityLines);
  const original = structuredClone(signed);
  const [line] = quantityLineViews(signed);
  assert.equal(line.confirmed, true);
  assert.equal(line.actualQuantity, line.bookQuantity);
  assert.equal(line.shortage, 0);
  assert.equal(line.surplus, 0);
  const { issues, duplicateCode } = campaignExceptions([signed]);
  assert.equal(duplicateCode, undefined);
  assert.deepEqual(issues.map(i => i.key), ['report1/missing/PC-A', 'report1/extra/extra1']);
  assert.ok(issues.every(i => i.department === department && i.reportId === signed._id));
  assert.match(issues[0].subject, /PC-A.*Phòng A/);
  assert.match(issues[1].subject, /PC-B.*Phòng B/);
  assert.deepEqual(signed, original);
});

test('an unlabelled asset still gets one source-verification task after it is linked to the ledger', () => {
  const item = { department, countPolicy: 'individual', equipmentName: 'Máy tính', equipmentCode: 'PC-A',
    presence: 'found', identificationMethod: 'tag', observedLocation: department, identityEvidence: 'PC-A', ...recorded };
  const extra = { _id: 'untagged', equipmentName: 'Máy tính chưa dán tem', ...recorded };
  const signed = report([item], [extra]);
  signed.quantityLines[0].bookQuantity = 2;
  assert.deepEqual(campaignExceptions([signed]).issues.map(i => i.key), ['report1/extra/untagged']);
  signed.quantityLines[0].bookQuantity = 1;
  signed.quantityLines[0].extraIds = [];
  assert.deepEqual(campaignExceptions([signed]).issues.map(i => i.key), ['report1/extra/untagged']);
});

test('a group short by one chair requires a quantity follow-up without inferring a specific missing chair', () => {
  for (const policy of [{ countPolicy: 'group' }, {}]) {
    const chair = { department, equipmentName: 'Ghế xếp', presence: 'missing', note: 'Ghi nhận trước khi đếm nhóm', ...recorded, ...policy };
    const signed = report(['GH-01', 'GH-02'].map(equipmentCode => ({ ...chair, equipmentCode })));
    const [group] = inventoryProductGroups(signed);
    signed.productCounts = [{ key: group.key, equipmentCodes: group.equipmentCodes, actualQuantity: 1, ...recorded }];
    const { issues } = campaignExceptions([signed]);
    assert.deepEqual(issues.map(i => i.key), ['report1/ledger/ledger1']);
    assert.match(issues[0].subject, /thiếu 1/);
    signed.productCounts[0].actualQuantity = 2;
    assert.deepEqual(campaignExceptions([signed]).issues, []);
    signed.productCounts = [];
    Object.assign(signed.items[1], { presence: 'found', actualStatus: 'Tốt', condition: 80, recommendation: 'Không' });
    assert.deepEqual(campaignExceptions([signed]).issues.map(i => i.key), ['report1/ledger/ledger1']);
  }
});
