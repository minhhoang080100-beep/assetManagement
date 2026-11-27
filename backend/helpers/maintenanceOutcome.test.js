import assert from 'node:assert/strict';
import test from 'node:test';
import { maintenanceItemCompletionSchema } from './schemas.js';

const common = { result: 'Đã kiểm tra bộ nguồn', performedBy: 'Kỹ thuật', completedDate: '2026-11-26' };
const acceptance = {
  testedBy: 'Người kiểm tra', receiverName: 'Đơn vị nhận', technicalCondition: 'Hoạt động bình thường',
  testResult: 'Đạt', acceptanceNote: 'Đồng ý nghiệm thu', acceptanceDate: '2026-11-26',
  attachment: '/uploads/maintenance.pdf',
};

test('maintenance acceptance retains the signed handover requirement and optional follow-up repair', () => {
  assert.ok(maintenanceItemCompletionSchema.safeParse({ ...common, acceptance }).success);
  assert.ok(maintenanceItemCompletionSchema.safeParse({
    ...common, acceptance, requiresRepair: true, repairIssue: 'Đề nghị thay vỏ ngoài bị nứt',
  }).success);
  assert.equal(maintenanceItemCompletionSchema.safeParse({
    ...common, acceptance: { ...acceptance, attachment: '' },
  }).success, false);
});

test('failed or untestable equipment can be sent to repair without a signed acceptance', () => {
  for (const testResult of ['Không đạt', 'Chưa thể chạy thử']) {
    const failure = {
      ...common, inspection: { testedBy: 'Người kiểm tra', testResult },
      repairIssue: 'Nguồn bị hỏng',
    };
    assert.ok(maintenanceItemCompletionSchema.safeParse(failure).success);
    assert.equal(maintenanceItemCompletionSchema.safeParse({ ...failure, repairIssue: '' }).success, false);
    assert.equal(maintenanceItemCompletionSchema.safeParse({ ...failure, acceptance }).success, false);
    assert.equal(maintenanceItemCompletionSchema.safeParse({ ...common, acceptance: { ...acceptance, testResult } }).success, false);
  }
});
