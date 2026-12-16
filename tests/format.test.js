import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ago, online } from '../src/lib/format.js';

test('ago', () => {
  const now = Date.parse('2026-12-16T12:00:00Z');
  assert.equal(ago(null, now), 'never');
  assert.equal(ago('2026-12-16T11:59:30Z', now), 'just now');
  assert.equal(ago('2026-12-16T11:50:00Z', now), '10 min ago');
  assert.equal(ago('2026-12-16T09:00:00Z', now), '3 h ago');
});

test('online uses lost-mode interval', () => {
  const now = Date.parse('2026-12-16T12:00:00Z');
  assert.equal(online({ last_seen: '2026-12-16T11:52:00Z' }, now), true);
  assert.equal(online({ last_seen: '2026-12-16T11:40:00Z' }, now), false);
  assert.equal(online({ last_seen: '2026-12-16T11:58:00Z', lost_mode: true }, now), false);
});
