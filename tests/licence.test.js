import { test } from 'node:test';
import assert from 'node:assert/strict';
import { licence, licenceBadge } from '../src/lib/licence.js';

const now = Date.parse('2026-12-17T12:00:00Z');
test('paid devices show no badge', () => {
  assert.equal(licence({ paid: true, licensed: true }).kind, 'paid');
  assert.equal(licenceBadge({ paid: true, licensed: true }), null);
});
test('trial days left and the 3-day warning', () => {
  const l = licence({ licensed: true, trial_until: '2026-12-27T12:00:00Z' }, now);
  assert.deepEqual([l.kind, l.days, l.soon], ['trial', 10, false]);
  assert.equal(licence({ licensed: true, trial_until: '2026-12-19T11:00:00Z' }, now).soon, true);
});
test('ended and pending', () => {
  assert.equal(licence({ licensed: false, trial_until: '2026-12-01T00:00:00Z' }, now).kind, 'ended');
  assert.equal(licence({ licensed: false, payment_pending: true, trial_until: '2026-12-01T00:00:00Z' }, now).kind, 'pending');
});
