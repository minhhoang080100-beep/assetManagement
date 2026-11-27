import assert from 'node:assert/strict';
import test from 'node:test';
import { getCommercialStage, prepareCommercialSubmission, requiresProcurementContract } from '../src/lib/procurementCommercial.ts';

test('commercial form applies the contract threshold to the selected total and the approved estimate', () => {
  const proc = { estimatedCost: 15_000_000, commercialRevision: 0 };
  const quotations = [
    { supplier: 'A', price: 20_000_000, attachment: '/uploads/a.pdf' },
    { supplier: 'B', price: 19_999_999, attachment: '/uploads/b.pdf' },
    { supplier: 'C', price: 24_000_000, attachment: '/uploads/c.pdf' },
  ];
  const form = { selectedSupplier: 'a', quotations, contractNumber: '', contractAttachment: '' };
  assert.equal(requiresProcurementContract(proc.estimatedCost, 'a', quotations), true);
  assert.equal(requiresProcurementContract(proc.estimatedCost, 'B', quotations), false);
  assert.match(prepareCommercialSubmission(proc, form).errors.join(' '), /số hợp đồng và tệp/);
  const documents = { contractNumber: 'HĐ 1', contractAttachment: '/uploads/hd.pdf' };
  const submitted = prepareCommercialSubmission(proc, { ...form, ...documents });
  assert.deepEqual(submitted.errors, []);
  assert.deepEqual(submitted.data.quotations, quotations);
  assert.equal(submitted.data.contractAttachment, documents.contractAttachment);
  const approved = { ...proc, ...submitted.data, status: 'TGĐ phê duyệt', commercialSubmittedAt: '2026-11-27' };
  assert.equal(getCommercialStage(approved), 'pending');
  assert.equal(getCommercialStage({ ...approved, contractApprovedBy: 'tgđ', contractApprovedAt: '2026-11-27' }), 'ready');
  const cheaper = prepareCommercialSubmission(proc, { ...form, ...documents, selectedSupplier: 'B' });
  assert.deepEqual(cheaper.errors, []);
  assert.equal(cheaper.data.contractAttachment, undefined);
  assert.equal(getCommercialStage({ ...approved, ...cheaper.data }), 'ready');
  assert.equal(requiresProcurementContract(20_000_000, 'B', quotations), true);
});
