import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTimestamp, normalizeTimestamp, normalizeTimestamps } from '../worker/src/util.js';

test('server timestamps: naive D1 datetime is UTC, offset forms keep instant', () => {
  assert.equal(normalizeTimestamp('2026-12-30 11:03:25'), '2026-12-30T11:03:25.000Z');
  assert.equal(normalizeTimestamp('2026-12-30T20:03:25+09:00'), '2026-12-30T11:03:25.000Z');
  assert.equal(normalizeTimestamp('2026-12-30T03:03:25-08:00'), '2026-12-30T11:03:25.000Z');
  assert.equal(parseTimestamp('not a date'), null);
  const out = normalizeTimestamps({ articles: [{ published_at: '2026-12-30 11:03:25', title: 'x' }], generated_at: '2026-12-30T20:03:25+09:00' });
  assert.equal(out.articles[0].published_at, '2026-12-30T11:03:25.000Z');
  assert.equal(out.generated_at, '2026-12-30T11:03:25.000Z');
  assert.equal(out.articles[0].title, 'x');
});

test('normalizeTimestamps keeps Date objects as ISO and date-only strings intact', () => {
  const out = normalizeTimestamps({
    when: new Date('2026-12-30T11:03:25Z'),
    nested: { at: new Date('2026-12-30T20:03:25+09:00') },
    day_at: '2026-12-30',
  });
  assert.equal(out.when, '2026-12-30T11:03:25.000Z');
  assert.equal(out.nested.at, '2026-12-30T11:03:25.000Z');
  assert.equal(out.day_at, '2026-12-30');
});
