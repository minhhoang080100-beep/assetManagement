import assert from 'node:assert/strict';
import test from 'node:test';
import { isHcth } from './accessControl.js';
import { APPROVAL_SCOPES, isDeputyLegacyCompatibilityEnabled } from './workflowApproval.js';

test('legacy role compatibility switches are strict and disabled unless exactly true', () => {
  const oldHcth = process.env.HCTH_LEGACY_ADMIN_COMPAT;
  const oldDeputy = process.env.DEPUTY_APPROVAL_LEGACY_COMPAT;
  try {
    delete process.env.HCTH_LEGACY_ADMIN_COMPAT;
    delete process.env.DEPUTY_APPROVAL_LEGACY_COMPAT;
    assert.equal(isHcth({ role: 'ADMIN' }), false);
    assert.equal(isDeputyLegacyCompatibilityEnabled(), false);

    process.env.HCTH_LEGACY_ADMIN_COMPAT = 'false';
    process.env.DEPUTY_APPROVAL_LEGACY_COMPAT = 'FALSE';
    assert.equal(isHcth({ role: 'ADMIN' }), false);
    assert.equal(isDeputyLegacyCompatibilityEnabled(), false);

    process.env.HCTH_LEGACY_ADMIN_COMPAT = 'true';
    process.env.DEPUTY_APPROVAL_LEGACY_COMPAT = 'true';
    assert.equal(isHcth({ role: 'ADMIN' }), true);
    assert.equal(isDeputyLegacyCompatibilityEnabled(), true);
  } finally {
    if (oldHcth === undefined) delete process.env.HCTH_LEGACY_ADMIN_COMPAT;
    else process.env.HCTH_LEGACY_ADMIN_COMPAT = oldHcth;
    if (oldDeputy === undefined) delete process.env.DEPUTY_APPROVAL_LEGACY_COMPAT;
    else process.env.DEPUTY_APPROVAL_LEGACY_COMPAT = oldDeputy;
  }
});

test('disposal is an explicit delegation scope', () => {
  assert.equal(APPROVAL_SCOPES.includes('DISPOSAL'), true);
});
