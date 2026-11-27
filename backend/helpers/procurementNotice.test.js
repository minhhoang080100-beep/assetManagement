import test from 'node:test';
import assert from 'node:assert/strict';
import { addRetentionYears, getEffectiveNoticeDeadline, isPastDeadline } from './procurementNotice.js';
import { getAnnualProcurementDeadlines } from './procurementTimeline.js';

test('annual SOP deadlines are canonical Vietnam end-of-day instants', () => {
  const deadlines = getAnnualProcurementDeadlines(2027);
  assert.equal(deadlines.noticeDeadline.toISOString(), '2027-01-14T16:59:59.999Z');
  assert.equal(deadlines.requestDeadline.toISOString(), '2027-01-29T16:59:59.999Z');
  assert.equal(deadlines.planDeadline.toISOString(), '2027-02-28T16:59:59.999Z');
  assert.equal(getAnnualProcurementDeadlines(2028).planDeadline.toISOString(), '2028-02-29T16:59:59.999Z');
});

test('uses the standard request and plan deadlines when no extension exists', () => {
  const notice = {
    requestDeadline: new Date('2027-01-30T16:59:59.999Z'),
    planDeadline: new Date('2027-03-01T16:59:59.999Z'),
  };
  assert.equal(getEffectiveNoticeDeadline(notice, 'REQUEST').toISOString(), notice.requestDeadline.toISOString());
  assert.equal(getEffectiveNoticeDeadline(notice, 'PLAN').toISOString(), notice.planDeadline.toISOString());
});

test('official extension replaces only its matching deadline', () => {
  const notice = {
    requestDeadline: new Date('2027-01-30T16:59:59.999Z'),
    planDeadline: new Date('2027-03-01T16:59:59.999Z'),
    requestExtension: { deadline: new Date('2027-02-10T16:59:59.999Z') },
  };
  assert.equal(getEffectiveNoticeDeadline(notice, 'REQUEST').toISOString(), '2027-02-10T16:59:59.999Z');
  assert.equal(getEffectiveNoticeDeadline(notice, 'PLAN').toISOString(), notice.planDeadline.toISOString());
});

test('deadline comparison is strict and retention adds ten calendar years', () => {
  const deadline = new Date('2027-01-30T16:59:59.999Z');
  assert.equal(isPastDeadline(deadline, deadline), false);
  assert.equal(isPastDeadline(new Date(deadline.getTime() + 1), deadline), true);
  assert.equal(addRetentionYears(new Date('2027-01-15T00:00:00.000Z')).getUTCFullYear(), 2037);
});
