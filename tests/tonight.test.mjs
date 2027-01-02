import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { summarizeRssHealth } from '../worker/src/openrouter.js';

const html = readFileSync(new URL('../html/index.html', import.meta.url), 'utf8');
const sw = readFileSync(new URL('../html/sw.js', import.meta.url), 'utf8');

test('read/unread: storage, cap, toggle, export/import compat', () => {
  assert.match(html, /infold_read_articles/);
  assert.match(html, /slice\(0, 500\)/);
  assert.match(html, /markArticleRead\(a\.id\)/);
  assert.match(html, /is-read/);
  assert.match(html, /read\.unreadOnly/);
  assert.match(html, /read_articles: loadReadArticles/);
  assert.match(html, /older exports without it still import/);
});
test('pwa offline: cache version, article cap, never-cache, push kept', () => {
  assert.match(sw, /infold-shell-v20/);
  assert.match(sw, /ARTICLE_CACHE_LIMIT = 30/);
  assert.match(sw, /isNeverCache/);
  assert.match(sw, /offlinePage/);
  assert.match(sw, /addEventListener\('push'/);
  assert.match(sw, /addEventListener\('notificationclick'/);
});
test('rss health summary: latest + consecutive failure warning', () => {
  const rows = [
    { source_name: 'A', ok: 0, error: 'HTTP 500', checked_at: 't4' },
    { source_name: 'A', ok: 0, error: 'HTTP 500', checked_at: 't3' },
    { source_name: 'A', ok: 0, error: 'HTTP 500', checked_at: 't2' },
    { source_name: 'A', ok: 1, item_count: 5, checked_at: 't1' },
    { source_name: 'B', ok: 1, item_count: 3, duration_ms: 10, checked_at: 't4' },
    { source_name: 'B', ok: 0, checked_at: 't3' },
  ];
  const out = summarizeRssHealth(rows);
  const a = out.find((x) => x.source_name === 'A');
  const b = out.find((x) => x.source_name === 'B');
  assert.equal(a.consecutive_failures, 3);
  assert.equal(a.warning, true);
  assert.equal(b.ok, true);
  assert.equal(b.consecutive_failures, 0);
  assert.equal(b.warning, false);
});

test('compare: self card has thumbnail column like other rows', () => {
  // .feed-item is a 2-column grid (thumb + body); without a .thumb child the
  // body lands in the narrow thumb column and the title is clipped.
  assert.match(html, /aria-current="true"><div class="thumb">/);
  assert.match(html, /thumbnail: a\.thumbnail, category: a\.category, self: true/);
});
