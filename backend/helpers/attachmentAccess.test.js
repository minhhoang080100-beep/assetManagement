import test from 'node:test';
import assert from 'node:assert/strict';
import { canAccessAttachmentReferences } from './attachmentAccess.js';

const path = '/uploads/1730000000000-3a6f61b7-4d8f-4e14-8890-acde12345678.pdf';
const otherPath = '/uploads/other.pdf';

test('department users can read only attachments referenced by their repair/procurement records', () => {
  const user = { role: 'USER', department: 'Kỹ thuật' };
  assert.equal(canAccessAttachmentReferences(user, path, {
    repair: { department: 'Kỹ thuật', attachment: path },
  }), true);
  assert.equal(canAccessAttachmentReferences(user, path, {
    procurement: { department: 'Kế toán', attachment: path },
  }), false);
  assert.equal(canAccessAttachmentReferences(user, path, {
    repair: { department: 'Kỹ thuật', attachment: otherPath },
  }), false);
});

test('issued procurement notices are readable by all authenticated departments, drafts are restricted', () => {
  const user = { role: 'USER', department: 'Kỹ thuật' };
  assert.equal(canAccessAttachmentReferences(user, path, {
    notices: [{ status: 'Đã ban hành', attachment: path }],
  }), true);
  assert.equal(canAccessAttachmentReferences(user, path, {
    notices: [{ status: 'Nháp', attachment: path }],
  }), false);
  assert.equal(canAccessAttachmentReferences({ role: 'HCTH', department: 'HCTH' }, path, {
    notices: [{ status: 'Nháp', attachment: path }],
  }), true);
});

test('maintenance acceptance is limited to its item department while notification covers participating departments', () => {
  const plan = {
    notification: { attachment: path },
    items: [
      { department: 'Kỹ thuật', acceptance: { attachment: otherPath } },
      { department: 'Kế toán', acceptance: { attachment: '/uploads/accounting.pdf' } },
    ],
  };
  assert.equal(canAccessAttachmentReferences({ role: 'USER', department: 'Kỹ thuật' }, path, {
    maintenancePlans: [plan],
  }), true);
  assert.equal(canAccessAttachmentReferences({ role: 'USER', department: 'Kinh doanh' }, path, {
    maintenancePlans: [plan],
  }), false);
  assert.equal(canAccessAttachmentReferences({ role: 'USER', department: 'Kỹ thuật' }, '/uploads/accounting.pdf', {
    maintenancePlans: [plan],
  }), false);
});

test('entity-privileged roles can read referenced repair/procurement attachments but not unbound uploads', () => {
  const references = { procurement: { department: 'Kế toán', contractAttachment: path } };
  assert.equal(canAccessAttachmentReferences({ role: 'ADMIN', department: 'CNTT' }, path, references), true);
  assert.equal(canAccessAttachmentReferences({ role: 'DIRECTOR', department: 'Ban TGĐ' }, path, references), true);
  assert.equal(canAccessAttachmentReferences({ role: 'ADMIN', department: 'CNTT' }, otherPath, references), false);
});

test('ADMIN cannot bypass notice and maintenance list scope by knowing an attachment URL', () => {
  const admin = { role: 'ADMIN', department: 'CNTT' };
  assert.equal(canAccessAttachmentReferences(admin, path, {
    notices: [{ status: 'Nháp', attachment: path }],
  }), false);
  assert.equal(canAccessAttachmentReferences(admin, path, {
    notices: [{ status: 'Đã ban hành', attachment: path }],
  }), true);
  assert.equal(canAccessAttachmentReferences(admin, path, {
    maintenancePlans: [{
      notification: { attachment: path },
      items: [{ department: 'Kế toán' }],
    }],
  }), false);
  assert.equal(canAccessAttachmentReferences(admin, path, {
    maintenancePlans: [{
      notification: { attachment: path },
      items: [{ department: 'CNTT' }],
    }],
  }), true);
});

test('registered upload provenance blocks a cross-department confused reference', () => {
  const references = {
    upload: { uploadedDepartment: 'Kế toán', uploadedAsHcth: false },
    repair: { department: 'Kỹ thuật', attachment: path },
  };
  assert.equal(canAccessAttachmentReferences({ role: 'USER', department: 'Kỹ thuật' }, path, references), false);
  assert.equal(canAccessAttachmentReferences({ role: 'HCTH', department: 'HCTH' }, path, references), false);

  references.upload.uploadedDepartment = 'Kỹ thuật';
  assert.equal(canAccessAttachmentReferences({ role: 'USER', department: 'Kỹ thuật' }, path, references), true);
});

test('registered workflow evidence must have been uploaded by HCTH', () => {
  const references = {
    upload: { uploadedDepartment: 'Kỹ thuật', uploadedAsHcth: false },
    repair: { department: 'Kỹ thuật', acceptance: { attachment: path } },
  };
  assert.equal(canAccessAttachmentReferences({ role: 'HCTH', department: 'HCTH' }, path, references), false);
  references.upload.uploadedAsHcth = true;
  assert.equal(canAccessAttachmentReferences({ role: 'HCTH', department: 'HCTH' }, path, references), true);
});

test('multiple and archived references do not deny an otherwise authorized attachment', () => {
  const user = { role: 'USER', department: 'Kỹ thuật' };
  assert.equal(canAccessAttachmentReferences(user, path, {
    repairs: [
      { department: 'Kế toán', attachment: path },
      { department: 'Kỹ thuật', attachment: path, archivedAt: new Date() },
    ],
  }), true);
  assert.equal(canAccessAttachmentReferences(user, path, {
    procurements: [
      { department: 'Kế toán', attachment: path },
      { department: 'Kỹ thuật', attachment: path, archivedAt: new Date() },
    ],
  }), true);
});

