import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../html/index.html', import.meta.url), 'utf8');
const wrangler = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');

function extract(startMarker, endMarker) {
  const start = html.indexOf(startMarker);
  const end = html.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, startMarker);
  return html.slice(start, end);
}

test('relative time: Intl, future clamp, 24h date fallback, absolute title/datetime', () => {
  const code = extract('function parseTimestamp(', 'let relativeTimeTimer');
  const state = { lang: 'ja' };
  const t = (key) => key === 'article.justNow' ? 'たった今' : key;
  const esc = (s) => String(s);
  const { parseTimestamp, fmtDate, relativeTimeText, timeHtml } = new Function('state', 't', 'esc',
    code + '; return { parseTimestamp, fmtDate, relativeTimeText, timeHtml };')(state, t, esc);
  const now = Date.parse('2026-12-30T12:00:00Z');
  assert.equal(relativeTimeText('2026-12-30T12:05:00Z', now), 'たった今');
  assert.match(relativeTimeText('2026-12-30T11:57:00Z', now), /3\s*分前/);
  assert.match(relativeTimeText('2026-12-30T10:00:00Z', now), /2\s*時間前/);
  assert.match(relativeTimeText('2026-12-29T11:59:00Z', now), /2026/);
  state.lang = 'en';
  assert.match(relativeTimeText('2026-12-30T11:57:00Z', now), /3 minutes ago/);
  const rendered = timeHtml('2026-12-30T11:57:00Z');
  assert.match(rendered, /datetime="2026-12-30T11:57:00\.000Z"/);
  assert.match(rendered, /title="[^"]+"/);
  assert.match(rendered, /data-relative-time=/);
  assert.match(html, /document\.addEventListener\('visibilitychange'/);
  assert.match(html, /if \(document\.hidden\) return;/);
  assert.match(html, /\}, 60000\);/);
});

test('article text size: four steps, CSS variables, storage and settings round-trip hooks', () => {
  for (const size of ['small', 'standard', 'large', 'xlarge']) {
    assert.match(html, new RegExp(size + ": \\{ fontSize:"));
  }
  assert.match(html, /--article-font-size/);
  assert.match(html, /--article-line-height/);
  assert.match(html, /infold_article_text_size/);
  assert.match(html, /article_text_size: loadArticleTextSize\(\)/);
  assert.match(html, /normalizeArticleTextSize\(raw\.article_text_size\)/);
  assert.match(html, /data-text-size/);
  assert.match(html, /aria-pressed/);
  assert.match(html, /\.article-main \.prose table \{ display: block; max-width: 100%; overflow-x: auto; \}/);
  assert.match(html, /\.article-main \.prose pre \{ max-width: 100%; overflow-x: auto; \}/);
});

test('heading anchors: deterministic slug, duplicates, TOC ids, progress and reduced motion', () => {
  const code = extract('function headingSlug(', 'function reducedMotion(');
  const { headingSlug } = new Function(code + '; return { headingSlug };')();
  assert.equal(headingSlug('Hello World!'), 'hello-world');
  assert.equal(headingSlug('生成AI の進化'), '生成ai-の進化');
  assert.equal(headingSlug('!!!'), 'section');
  assert.match(html, /let count = \(used\.get\(base\) \|\| 0\) \+ 1;/);
  assert.match(html, /h\.id = candidate;/);
  assert.match(html, /querySelectorAll\('\[id\]'\)/);
  assert.match(html, /data-heading-anchor/);
  assert.match(html, /data-toc="' \+ esc\(h\.id\)/);
  assert.match(html, /location\.hash\.length > 1/);
  assert.match(html, /reading-progress/);
  assert.match(html, /prefers-reduced-motion: reduce/);
  assert.match(html, /line\.startsWith\('### '\)/);
});

test('guardrails stay intact', () => {
  assert.match(wrangler, /"BILLING_ENABLED": "false"/);
  assert.doesNotMatch(html, /ninja|admax/i);
  assert.match(html, /MEAX_SRC/);
});

test('timezone: relative label identical in JST/UTC/Pacific, absolute converts, naive is UTC', () => {
  const code = extract('function parseTimestamp(', 'let relativeTimeTimer');
  const state = { lang: 'ja' };
  const t = (key) => key === 'article.justNow' ? 'たった今' : key;
  const esc = (s) => String(s);
  const { parseTimestamp, fmtDate, relativeTimeText, timeHtml } = new Function('state', 't', 'esc',
    code + '; return { parseTimestamp, fmtDate, relativeTimeText, timeHtml };')(state, t, esc);
  // 20:03 JST = 11:03 UTC = 03:03 PST on 2026-12-30.
  const published = '2026-12-30T11:03:25.393Z';
  const now = Date.parse('2026-12-30T14:03:25.393Z');
  assert.match(relativeTimeText(published, now), /3\s*時間前/);
  // Naive D1 datetime('now') form is the same UTC instant.
  assert.equal(parseTimestamp('2026-12-30 11:03:25').toISOString(), '2026-12-30T11:03:25.000Z');
  assert.match(relativeTimeText('2026-12-30 11:03:25', now), /3\s*時間前/);
  assert.match(timeHtml('2026-12-30 11:03:25'), /datetime="2026-12-30T11:03:25\.000Z"/);
  const jst = fmtDate(published, true, 'Asia/Tokyo');
  const utc = fmtDate(published, true, 'UTC');
  const pacific = fmtDate(published, true, 'America/Los_Angeles');
  assert.match(jst, /20:03/);
  assert.match(utc, /11:03/);
  assert.match(pacific, /03:03|3:03/);
  assert.notEqual(jst, utc);
  assert.notEqual(utc, pacific);
});
