// Tests for INFOLD 3.0 backend (worker/src/v3.js).
// Run: node --test tests/v3.test.mjs
//
// Pure-function tests always run. Handler tests use node:sqlite
// (Node >= 22.5) wrapped as a minimal D1 double so the real SQL is
// exercised; on older Node they are skipped, not failed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  handleV3,
  handleAdminV3,
  ensureV3Tables,
  validateCommentBody,
  escapeXml,
  buildShareCardSvg,
  parseOpml,
  REACTION_KINDS,
} from '../worker/src/v3.js';

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch { /* older Node: DB tests skipped below */ }
const dbTest = DatabaseSync
  ? test
  : (name, fn) => test(name, { skip: 'node:sqlite unavailable' }, fn);

// ------------------------------------------------------------------
// Pure functions
// ------------------------------------------------------------------

test('REACTION_KINDS are the three stable keys', () => {
  assert.deepEqual([...REACTION_KINDS], ['like', 'insight', 'surprise']);
});

test('validateCommentBody: empty / whitespace / non-string rejected', () => {
  assert.deepEqual(validateCommentBody(''), { ok: false, error: 'empty' });
  assert.deepEqual(validateCommentBody('  \n '), { ok: false, error: 'empty' });
  assert.deepEqual(validateCommentBody(null), { ok: false, error: 'empty' });
  assert.deepEqual(validateCommentBody(42), { ok: false, error: 'empty' });
});

test('validateCommentBody: 150 code points ok, 151 too_long (emoji = 1)', () => {
  assert.equal(validateCommentBody('あ'.repeat(150)).ok, true);
  assert.deepEqual(validateCommentBody('あ'.repeat(151)), { ok: false, error: 'too_long' });
  assert.equal(validateCommentBody('😀'.repeat(150)).ok, true);
  assert.equal(validateCommentBody('😀'.repeat(151)).ok, false);
});

test('validateCommentBody: NG words rejected, incl. spaced evasion', () => {
  assert.deepEqual(validateCommentBody('死ね'), { ok: false, error: 'ng_word' });
  assert.deepEqual(validateCommentBody('死 ね'), { ok: false, error: 'ng_word' });
  assert.deepEqual(validateCommentBody('ＦＵＣＫ'), { ok: false, error: 'ng_word' });
  assert.equal(validateCommentBody('この記事は分かりやすかった').ok, true);
  assert.deepEqual(validateCommentBody('  こんにちは  '), { ok: true, body: 'こんにちは' });
});

test('escapeXml escapes all five characters and drops controls', () => {
  assert.equal(
    escapeXml(`<a href="x">&'</a>`),
    '&lt;a href=&quot;x&quot;&gt;&amp;&apos;&lt;/a&gt;'
  );
  assert.equal(escapeXml('a\u0001b'), 'ab');
  assert.equal(escapeXml(null), '');
});

test('buildShareCardSvg: 1200x630, brand colors, escaped title, N logo', () => {
  const svg = buildShareCardSvg({
    title: '<script>alert(1)</script> & "quoted"',
    description: '説明 <b>太字</b>',
    category: 'ai',
    source_name: 'A&B',
    published_at: '2026-12-31T00:00:00.000Z',
  });
  assert.ok(svg.includes('width="1200" height="630"'));
  assert.ok(svg.includes('#83C441'));
  assert.ok(svg.includes('#101114'));
  assert.ok(svg.includes('>N</text>'));
  assert.ok(svg.includes('&lt;script&gt;'));
  assert.ok(!svg.includes('<script>'));
  assert.ok(svg.includes('A&amp;B'));
  assert.ok(svg.includes('2026-12-31'));
});

test('buildShareCardSvg: long Japanese title wraps to multiple lines', () => {
  const svg = buildShareCardSvg({ title: 'あ'.repeat(120) });
  const titleLines = svg.match(/font-weight="700" fill="#FFFFFF"/g) || [];
  assert.ok(titleLines.length >= 2 && titleLines.length <= 4);
  assert.ok(svg.includes('…'));
});

test('parseOpml: outlines, entities, dedupe, unsafe URLs dropped', () => {
  const feeds = parseOpml(`<?xml version="1.0"?>
<opml version="2.0"><body>
  <outline text="Folder">
    <outline text="Example &amp; Co" title="Example &amp; Co" type="rss"
             xmlUrl="https://example.com/feed.xml?a=1&amp;b=2" htmlUrl="https://example.com/"/>
    <outline text='Single' xmlUrl='https://single.example/rss'/>
    <outline text="Dup" xmlUrl="https://example.com/feed.xml?a=1&amp;b=2"/>
    <outline text="Evil" xmlUrl="javascript:alert(1)"/>
    <outline text="NoFeed" htmlUrl="https://example.com/"/>
  </outline>
</body></opml>`);
  assert.equal(feeds.length, 2);
  assert.deepEqual(feeds[0], {
    title: 'Example & Co',
    xmlUrl: 'https://example.com/feed.xml?a=1&b=2',
    htmlUrl: 'https://example.com/',
  });
  assert.equal(feeds[1].xmlUrl, 'https://single.example/rss');
  assert.equal(feeds[1].htmlUrl, '');
  assert.deepEqual(parseOpml(''), []);
  assert.deepEqual(parseOpml(null), []);
});

test('migration 0008 and openrouter why_important wiring exist', () => {
  const migration = readFileSync(new URL('../migrations/0008_v3.sql', import.meta.url), 'utf8');
  for (const table of ['comments', 'comment_reports', 'reactions']) {
    assert.ok(migration.includes(`CREATE TABLE IF NOT EXISTS ${table}`), table);
  }
  const openrouter = readFileSync(new URL('../worker/src/openrouter.js', import.meta.url), 'utf8');
  assert.ok(openrouter.includes('INFOLD視点：なぜ重要か'));
  assert.ok(openrouter.includes('why_important'));
});

// ------------------------------------------------------------------
// D1 double over node:sqlite + seed data
// ------------------------------------------------------------------

function d1Double(sqlite) {
  const wrap = (sql, params) => ({
    bind: (...args) => wrap(sql, args),
    first: async () => sqlite.prepare(sql).get(...params.map(norm)) ?? null,
    all: async () => ({ results: sqlite.prepare(sql).all(...params.map(norm)) }),
    run: async () => {
      const r = sqlite.prepare(sql).run(...params.map(norm));
      return {
        success: true,
        meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) },
      };
    },
  });
  const norm = (v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v);
  return { prepare: (sql) => wrap(sql, []) };
}

function jstToday() {
  const d = new Date(Date.now() + 9 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}
function jstDayStartUtc(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return Date.UTC(y, m - 1, d) - 9 * 60 * 60 * 1000;
}
function todayAtJst(hour, minute = 0) {
  return new Date(jstDayStartUtc(jstToday()) + (hour * 60 + minute) * 60 * 1000).toISOString();
}
function jstDateOffset(days) {
  const [y, m, d] = jstToday().split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

async function sha256hex(s) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function makeEnv({ turnstileSecret = null, turnstileSiteKey = 'site-key-123' } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE articles (
      id INTEGER PRIMARY KEY, title TEXT, description TEXT DEFAULT '',
      content TEXT DEFAULT '', thumbnail TEXT DEFAULT '', category TEXT DEFAULT 'other',
      status TEXT DEFAULT 'draft', featured INTEGER DEFAULT 0,
      source_url TEXT, source_name TEXT, published_at TEXT,
      created_at TEXT, updated_at TEXT, is_automated INTEGER DEFAULT 0);
    CREATE TABLE readers (
      id INTEGER PRIMARY KEY, email TEXT, password_hash TEXT, name TEXT DEFAULT '',
      created_at TEXT, updated_at TEXT);
    CREATE TABLE reader_sessions (
      id TEXT PRIMARY KEY, reader_id INTEGER, token_hash TEXT, expires_at TEXT,
      created_at TEXT);
    CREATE TABLE article_views (
      article_id INTEGER PRIMARY KEY, count INTEGER NOT NULL DEFAULT 0, updated_at TEXT);
    CREATE TABLE automation_state (
      date TEXT PRIMARY KEY, status TEXT, last_attempt_at TEXT, next_retry_at TEXT,
      attempt_count INTEGER DEFAULT 0, article_id INTEGER, error TEXT,
      created_at TEXT, updated_at TEXT);
  `);
  const insertArticle = sqlite.prepare(
    `INSERT INTO articles (id, title, description, content, category, status, featured,
       source_name, published_at, is_automated)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  insertArticle.run(1, 'OpenAI、GPT-Adaを発表', 'OpenAIがGPT-Adaを発表した', '本文', 'ai', 'published', 1, 'OpenAI', todayAtJst(8), 1);
  insertArticle.run(2, '新型チップ発表', 'チップの話', '本文', 'it', 'published', 0, 'GIGAZINE', todayAtJst(12, 30), 1);
  insertArticle.run(3, 'OpenAI GPT-Ada 料金を公開', 'OpenAIのGPT-Ada料金', '本文', 'ai', 'published', 0, 'OpenAI', todayAtJst(20), 1);
  insertArticle.run(4, 'Web標準の新仕様', 'Webの話', '本文', 'web', 'published', 0, 'GIZMODO', todayAtJst(9), 0);
  insertArticle.run(5, 'AIモデルの新研究', '研究の話', '本文', 'ai', 'published', 0, 'GIGAZINE', twoDaysAgo, 0);
  insertArticle.run(6, '下書き記事', 'draft', '本文', 'ai', 'draft', 0, 'DraftSource', todayAtJst(10), 1);
  insertArticle.run(7, '古い記事 100%_test', 'old', 'literal 100%_ here', 'other', 'published', 0, 'OldSource', thirtyDaysAgo, 0);
  insertArticle.run(8, '1000Xtest の話', 'wildcard trap', '本文', 'other', 'published', 0, 'OldSource', thirtyDaysAgo, 0);
  insertArticle.run(9, 'A&B のニュース', 'amp', '本文', 'other', 'published', 0, 'A&B News', thirtyDaysAgo, 0);
  sqlite.prepare('INSERT INTO article_views (article_id, count) VALUES (?, ?)').run(5, 999);
  sqlite.prepare('INSERT INTO article_views (article_id, count) VALUES (?, ?)').run(1, 10);
  const insertAuto = sqlite.prepare(
    'INSERT INTO automation_state (date, status, attempt_count, updated_at) VALUES (?, ?, 1, ?)'
  );
  insertAuto.run(`${jstToday()}#08`, 'success', todayAtJst(8));
  insertAuto.run(`${jstToday()}#12`, 'success', todayAtJst(12));
  insertAuto.run(`${jstDateOffset(-1)}#20`, 'failed', todayAtJst(8));
  insertAuto.run(`${jstDateOffset(-20)}#08`, 'failed', thirtyDaysAgo);

  sqlite.prepare("INSERT INTO readers (id, email, password_hash, name) VALUES (1, 'secret@example.com', 'x', 'テスト読者')").run();
  sqlite.prepare("INSERT INTO readers (id, email, password_hash, name) VALUES (2, 'noname@example.com', 'x', '')").run();
  const token = 'test-reader-token';
  sqlite.prepare(
    'INSERT INTO reader_sessions (id, reader_id, token_hash, expires_at) VALUES (?, 1, ?, ?)'
  ).run('sess-1', await sha256hex(token), new Date(Date.now() + 86400000).toISOString());

  const env = { DB: d1Double(sqlite), TURNSTILE_SITE_KEY: turnstileSiteKey };
  if (turnstileSecret) env.TURNSTILE_SECRET_KEY = turnstileSecret;
  return { env, sqlite, readerCookie: `infold_reader_session=${token}` };
}

function makeRequest(path, { method = 'GET', body, cookie, headers = {} } = {}) {
  const url = new URL(`https://infold.f5.si${path}`);
  const init = { method, headers: { ...headers } };
  if (cookie) init.headers.Cookie = cookie;
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  return { request: new Request(url, init), url, path: url.pathname, method };
}

async function callV3(env, path, opts) {
  const { request, url, path: p, method } = makeRequest(path, opts);
  return handleV3(request, env, url, p, method);
}
async function callAdmin(env, path, opts) {
  const { request, url, path: p, method } = makeRequest(path, opts);
  return handleAdminV3(request, env, url, p, method);
}

function stubFetch(impl) {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  return () => { globalThis.fetch = original; };
}
const turnstileOk = async () => new Response(JSON.stringify({ success: true }), {
  headers: { 'Content-Type': 'application/json' },
});
const turnstileNg = async () => new Response(JSON.stringify({ success: false }), {
  headers: { 'Content-Type': 'application/json' },
});

// ------------------------------------------------------------------
// Handler tests
// ------------------------------------------------------------------

dbTest('digest today: automated articles in time order with slot labels', async () => {
  const { env } = await makeEnv();
  const resp = await callV3(env, '/api/v3/digest?range=today');
  assert.equal(resp.status, 200);
  const data = await resp.json();
  assert.equal(data.range, 'today');
  assert.deepEqual(data.articles.map((a) => a.id), [1, 2, 3]);
  assert.deepEqual(data.articles.map((a) => a.slot), ['朝', '昼', '夜']);
});

dbTest('digest week: view count first; invalid range is 400', async () => {
  const { env } = await makeEnv();
  const data = await (await callV3(env, '/api/v3/digest?range=week')).json();
  assert.equal(data.articles[0].id, 5); // 999 views
  assert.ok(data.articles.length <= 10);
  assert.ok(!data.articles.some((a) => a.id === 6)); // draft excluded
  assert.ok(!data.articles.some((a) => a.id === 7)); // older than 7 days
  assert.equal((await callV3(env, '/api/v3/digest?range=month')).status, 400);
});

dbTest('curation: today / weeklyPopular / special(AI)', async () => {
  const { env } = await makeEnv();
  const data = await (await callV3(env, '/api/v3/curation')).json();
  assert.ok(data.today.length >= 1 && data.today.length <= 6);
  assert.equal(data.weeklyPopular[0].id, 5);
  assert.ok(data.special.length >= 3);
  assert.ok(data.special.every((a) => a.category === 'ai'));
});

dbTest('search: q / source / category / JST date range / LIKE escaping', async () => {
  const { env } = await makeEnv();
  let data = await (await callV3(env, '/api/v3/search?q=OpenAI')).json();
  assert.equal(data.total, 2);
  data = await (await callV3(env, '/api/v3/search?source=GIGAZINE')).json();
  assert.deepEqual(data.articles.map((a) => a.id).sort(), [2, 5]);
  data = await (await callV3(env, '/api/v3/search?category=ai')).json();
  assert.equal(data.total, 3); // draft excluded
  const today = jstToday();
  data = await (await callV3(env, `/api/v3/search?from=${today}&to=${today}`)).json();
  assert.equal(data.total, 4);
  // LIKE wildcards in q are literal: only article 7 contains "100%_".
  data = await (await callV3(env, `/api/v3/search?q=${encodeURIComponent('100%_')}`)).json();
  assert.deepEqual(data.articles.map((a) => a.id), [7]);
  assert.equal((await callV3(env, '/api/v3/search?from=2026-02-30')).status, 400);
  assert.equal((await callV3(env, '/api/v3/search?from=2026-12-31&to=2026-12-01')).status, 400);
});

dbTest('sources: published-only aggregation', async () => {
  const { env } = await makeEnv();
  const data = await (await callV3(env, '/api/v3/sources')).json();
  const byName = Object.fromEntries(data.sources.map((s) => [s.name, s.count]));
  assert.equal(byName.OpenAI, 2);
  assert.equal(byName.GIGAZINE, 2);
  assert.equal(byName.DraftSource, undefined);
});

dbTest('opml export: content type, rss.xml links, escaped source names', async () => {
  const { env } = await makeEnv();
  const resp = await callV3(env, '/api/v3/opml');
  assert.equal(resp.status, 200);
  assert.match(resp.headers.get('content-type'), /text\/x-opml/);
  const body = await resp.text();
  assert.ok(body.includes('xmlUrl="https://infold.f5.si/rss.xml"'));
  assert.ok(body.includes('https://infold.f5.si/rss.xml?source=OpenAI'));
  assert.ok(body.includes('A%26B%20News'));
  assert.ok(body.includes('A&amp;B News'));
  assert.ok(!body.includes('A&B News'));
  // Round-trip through our own parser.
  const feeds = parseOpml(body);
  assert.ok(feeds.some((f) => f.xmlUrl === 'https://infold.f5.si/rss.xml'));
});

dbTest('opml import: parses body, rejects missing opml', async () => {
  const { env } = await makeEnv();
  const resp = await callV3(env, '/api/v3/opml/import', {
    method: 'POST',
    body: { opml: '<opml><body><outline text="X" xmlUrl="https://x.example/feed"/></body></opml>' },
  });
  assert.equal(resp.status, 200);
  assert.deepEqual((await resp.json()).feeds, [
    { title: 'X', xmlUrl: 'https://x.example/feed', htmlUrl: '' },
  ]);
  assert.equal(
    (await callV3(env, '/api/v3/opml/import', { method: 'POST', body: {} })).status,
    400
  );
});

dbTest('comments: list shape, login required, fail-closed without Turnstile secret', async () => {
  const { env, readerCookie } = await makeEnv(); // no secret
  let resp = await callV3(env, '/api/v3/articles/1/comments');
  assert.equal(resp.status, 200);
  let data = await resp.json();
  assert.deepEqual(data.comments, []);
  assert.equal(data.turnstileSiteKey, 'site-key-123');
  assert.equal(data.canPost, false);

  resp = await callV3(env, '/api/v3/articles/1/comments', {
    method: 'POST', body: { body: 'hello' },
  });
  assert.equal(resp.status, 401);

  resp = await callV3(env, '/api/v3/articles/1/comments', {
    method: 'POST', cookie: readerCookie, body: { body: 'hello', turnstileToken: 't' },
  });
  assert.equal(resp.status, 503);
  assert.equal((await resp.json()).error, 'turnstile_not_configured');

  assert.equal((await callV3(env, '/api/v3/articles/999/comments')).status, 404);
});

dbTest('comments: post with Turnstile, validation, no email leak', async () => {
  const { env, readerCookie } = await makeEnv({ turnstileSecret: 'secret' });
  const restore = stubFetch(turnstileOk);
  try {
    let resp = await callV3(env, '/api/v3/articles/1/comments', {
      method: 'POST', cookie: readerCookie,
      body: { body: 'いい記事でした', turnstileToken: 'tok' },
    });
    assert.equal(resp.status, 201);
    const created = (await resp.json()).comment;
    assert.equal(created.author, 'テスト読者');
    assert.ok(created.id >= 1);

    resp = await callV3(env, '/api/v3/articles/1/comments', {
      method: 'POST', cookie: readerCookie,
      body: { body: '死ね', turnstileToken: 'tok' },
    });
    assert.equal(resp.status, 400);
    assert.equal((await resp.json()).error, 'ng_word');

    resp = await callV3(env, '/api/v3/articles/1/comments', {
      method: 'POST', cookie: readerCookie,
      body: { body: 'あ'.repeat(151), turnstileToken: 'tok' },
    });
    assert.equal(resp.status, 400);
  } finally {
    restore();
  }
  const listResp = await callV3(env, '/api/v3/articles/1/comments', { cookie: readerCookie });
  const text = await listResp.text();
  assert.ok(!text.includes('secret@example.com'));
  const data = JSON.parse(text);
  assert.equal(data.comments.length, 1);
  assert.equal(data.canPost, true);
});

dbTest('comments: Turnstile failure is 403', async () => {
  const { env, readerCookie } = await makeEnv({ turnstileSecret: 'secret' });
  const restore = stubFetch(turnstileNg);
  try {
    const resp = await callV3(env, '/api/v3/articles/1/comments', {
      method: 'POST', cookie: readerCookie,
      body: { body: 'hello', turnstileToken: 'bad' },
    });
    assert.equal(resp.status, 403);
  } finally {
    restore();
  }
});

dbTest('comments: 5 posts in 10 minutes -> 429', async () => {
  const { env, sqlite, readerCookie } = await makeEnv({ turnstileSecret: 'secret' });
  await ensureV3Tables(env);
  const insert = sqlite.prepare(
    "INSERT INTO comments (article_id, reader_id, body, status, created_at) VALUES (1, 1, ?, 'published', ?)"
  );
  for (let i = 0; i < 5; i++) insert.run(`c${i}`, new Date().toISOString());
  const restore = stubFetch(turnstileOk);
  try {
    const resp = await callV3(env, '/api/v3/articles/1/comments', {
      method: 'POST', cookie: readerCookie,
      body: { body: '6件目', turnstileToken: 'tok' },
    });
    assert.equal(resp.status, 429);
  } finally {
    restore();
  }
});

dbTest('report: login required, duplicate report ignored', async () => {
  const { env, sqlite, readerCookie } = await makeEnv({ turnstileSecret: 'secret' });
  await ensureV3Tables(env);
  sqlite.prepare(
    "INSERT INTO comments (id, article_id, reader_id, body, status, created_at) VALUES (10, 1, 2, 'spam?', 'published', ?)"
  ).run(new Date().toISOString());

  assert.equal(
    (await callV3(env, '/api/v3/comments/10/report', { method: 'POST', body: {} })).status,
    401
  );
  for (let i = 0; i < 2; i++) {
    const resp = await callV3(env, '/api/v3/comments/10/report', {
      method: 'POST', cookie: readerCookie, body: { reason: '荒らし' },
    });
    assert.equal(resp.status, 200);
    assert.deepEqual(await resp.json(), { ok: true });
  }
  const count = sqlite.prepare('SELECT COUNT(*) AS c FROM comment_reports').get().c;
  assert.equal(count, 1);
  assert.equal(
    (await callV3(env, '/api/v3/comments/999/report', {
      method: 'POST', cookie: readerCookie, body: {},
    })).status,
    404
  );
});

dbTest('reactions: anon toggle, reader identity separate, invalid kind', async () => {
  const { env, readerCookie } = await makeEnv();
  const anonHeaders = { 'CF-Connecting-IP': '203.0.113.1', 'User-Agent': 'TestUA' };
  let data = await (await callV3(env, '/api/v3/articles/1/reactions', { headers: anonHeaders })).json();
  assert.deepEqual(data, { counts: { like: 0, insight: 0, surprise: 0 }, mine: [] });

  data = await (await callV3(env, '/api/v3/articles/1/reactions', {
    method: 'POST', headers: anonHeaders, body: { kind: 'like' },
  })).json();
  assert.equal(data.active, true);
  assert.equal(data.counts.like, 1);
  assert.deepEqual(data.mine, ['like']);

  // A logged-in reader has a separate identity: mine is empty for them.
  data = await (await callV3(env, '/api/v3/articles/1/reactions', { cookie: readerCookie })).json();
  assert.equal(data.counts.like, 1);
  assert.deepEqual(data.mine, []);

  data = await (await callV3(env, '/api/v3/articles/1/reactions', {
    method: 'POST', headers: anonHeaders, body: { kind: 'like' },
  })).json();
  assert.equal(data.active, false);
  assert.equal(data.counts.like, 0);

  assert.equal(
    (await callV3(env, '/api/v3/articles/1/reactions', {
      method: 'POST', headers: anonHeaders, body: { kind: 'love' },
    })).status,
    400
  );
  assert.equal((await callV3(env, '/api/v3/articles/999/reactions')).status, 404);
});

dbTest('share card endpoint and compare endpoint', async () => {
  const { env } = await makeEnv();
  const resp = await callV3(env, '/api/v3/share/1.svg');
  assert.equal(resp.status, 200);
  assert.match(resp.headers.get('content-type'), /image\/svg\+xml/);
  assert.ok((await resp.text()).includes('OpenAI'));
  assert.equal((await callV3(env, '/api/v3/share/999.svg')).status, 404);

  const data = await (await callV3(env, '/api/v3/articles/1/compare')).json();
  assert.equal(data.article.id, 1);
  assert.ok(data.related.some((r) => r.id === 3));
  assert.deepEqual(data.sources.find((s) => s.name === 'OpenAI'), { name: 'OpenAI', count: 2 });
  assert.equal((await callV3(env, '/api/v3/articles/999/compare')).status, 404);
});

dbTest('admin analytics: popular / sources / automation 14d', async () => {
  const { env } = await makeEnv();
  const data = await (await callAdmin(env, '/api/admin/v3/analytics')).json();
  assert.equal(data.popular[0].id, 5);
  assert.equal(data.popular[0].views, 999);
  const openai = data.sources.find((s) => s.name === 'OpenAI');
  assert.equal(openai.articles, 2);
  assert.equal(openai.views, 10);
  assert.equal(data.automation.total, 3); // 20-days-ago row excluded
  assert.equal(data.automation.success, 2);
  assert.equal(data.automation.failed, 1);
  assert.equal(data.automation.successRate, 0.667);
  assert.equal(data.automation.recent.length, 3);
});

dbTest('admin comments: list with reports, hide, delete', async () => {
  const { env, sqlite, readerCookie } = await makeEnv({ turnstileSecret: 'secret' });
  await ensureV3Tables(env);
  sqlite.prepare(
    "INSERT INTO comments (id, article_id, reader_id, body, status, created_at) VALUES (20, 1, 1, '管理対象', 'published', ?)"
  ).run(new Date().toISOString());
  // Own comments cannot be reported, so seed another reader's report.
  sqlite.prepare(
    "INSERT INTO comment_reports (comment_id, reader_id, reason, created_at) VALUES (20, 2, 'x', ?)"
  ).run(new Date().toISOString());

  let resp = await callAdmin(env, '/api/admin/comments');
  const text = await resp.text();
  assert.ok(!text.includes('secret@example.com'));
  let data = JSON.parse(text);
  assert.equal(data.comments.length, 1);
  assert.equal(data.comments[0].article_title, 'OpenAI、GPT-Adaを発表');
  assert.equal(data.comments[0].author, 'テスト読者');
  assert.equal(data.comments[0].reports, 1);

  assert.equal((await callAdmin(env, '/api/admin/comments?status=bogus')).status, 400);

  resp = await callAdmin(env, '/api/admin/comments/20/hide', { method: 'POST', body: {} });
  assert.equal(resp.status, 200);
  data = await (await callV3(env, '/api/v3/articles/1/comments')).json();
  assert.equal(data.comments.length, 0); // hidden from public list
  data = await (await callAdmin(env, '/api/admin/comments?status=hidden')).json();
  assert.equal(data.comments.length, 1);

  resp = await callAdmin(env, '/api/admin/comments/20', { method: 'DELETE' });
  assert.equal(resp.status, 200);
  data = await (await callAdmin(env, '/api/admin/comments')).json();
  assert.equal(data.comments.length, 0);
  assert.equal(
    (await callAdmin(env, '/api/admin/comments/20', { method: 'DELETE' })).status,
    404
  );
});

dbTest('unknown v3 routes return null; ensureV3Tables is idempotent', async () => {
  const { env } = await makeEnv();
  assert.equal(await callV3(env, '/api/v3/unknown'), null);
  assert.equal(await callAdmin(env, '/api/admin/v3/unknown'), null);
  assert.equal(await callAdmin(env, '/api/admin/comments/abc'), null);
  await ensureV3Tables(env);
  await ensureV3Tables(env);
});

dbTest('report: own and hidden comments rejected', async () => {
  const { env, sqlite, readerCookie } = await makeEnv({ turnstileSecret: 'secret' });
  await ensureV3Tables(env);
  const ins = sqlite.prepare(
    "INSERT INTO comments (id, article_id, reader_id, body, status, created_at) VALUES (?, 1, ?, 'x', ?, ?)"
  );
  ins.run(30, 1, 'published', new Date().toISOString());
  ins.run(31, 2, 'hidden', new Date().toISOString());
  assert.equal(
    (await callV3(env, '/api/v3/comments/30/report', { method: 'POST', cookie: readerCookie, body: {} })).status,
    403
  );
  assert.equal(
    (await callV3(env, '/api/v3/comments/31/report', { method: 'POST', cookie: readerCookie, body: {} })).status,
    404
  );
});

dbTest('comments: pagination limit/offset/total/nextOffset', async () => {
  const { env, sqlite } = await makeEnv();
  await ensureV3Tables(env);
  const ins = sqlite.prepare(
    "INSERT INTO comments (article_id, reader_id, body, status, created_at) VALUES (1, 2, ?, 'published', ?)"
  );
  for (let i = 0; i < 5; i++) ins.run(`c${i}`, new Date().toISOString());
  let data = await (await callV3(env, '/api/v3/articles/1/comments?limit=2&offset=0')).json();
  assert.equal(data.comments.length, 2);
  assert.equal(data.total, 5);
  assert.equal(data.nextOffset, 2);
  data = await (await callV3(env, '/api/v3/articles/1/comments?limit=2&offset=4')).json();
  assert.equal(data.comments.length, 1);
  assert.equal(data.nextOffset, null);
  data = await (await callAdmin(env, '/api/admin/comments?limit=2&offset=2')).json();
  assert.equal(data.comments.length, 2);
  assert.equal(data.total, 5);
  assert.equal(data.nextOffset, 4);
});

dbTest('reactions: UA rotation does not mint a new anon identity', async () => {
  const { env } = await makeEnv();
  const h1 = { 'CF-Connecting-IP': '203.0.113.9', 'User-Agent': 'UA-One' };
  const h2 = { 'CF-Connecting-IP': '203.0.113.9', 'User-Agent': 'UA-Two-Rotated' };
  let data = await (await callV3(env, '/api/v3/articles/1/reactions', {
    method: 'POST', headers: h1, body: { kind: 'like' },
  })).json();
  assert.equal(data.counts.like, 1);
  data = await (await callV3(env, '/api/v3/articles/1/reactions', { headers: h2 })).json();
  assert.deepEqual(data.mine, ['like']);
  data = await (await callV3(env, '/api/v3/articles/1/reactions', {
    method: 'POST', headers: h2, body: { kind: 'like' },
  })).json();
  assert.equal(data.active, false);
  assert.equal(data.counts.like, 0);
});

dbTest('comments: parallel posts cannot exceed 5 per 10 minutes', async () => {
  const { env, sqlite, readerCookie } = await makeEnv({ turnstileSecret: 'secret' });
  const restore = stubFetch(turnstileOk);
  try {
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        callV3(env, '/api/v3/articles/1/comments', {
          method: 'POST', cookie: readerCookie,
          body: { body: `並行${i}`, turnstileToken: 'tok' },
        }).then((r) => r.status)
      )
    );
    assert.equal(results.filter((s) => s === 201).length, 5);
    assert.equal(results.filter((s) => s === 429).length, 5);
  } finally {
    restore();
  }
  const count = sqlite.prepare('SELECT COUNT(*) AS c FROM comments').get().c;
  assert.equal(count, 5);
});

test('comments box sits right after the article body, before support/related', () => {
  const html = readFileSync(new URL('../html/index.html', import.meta.url), 'utf8');
  const inject = html.slice(html.indexOf('function injectArticleV3'), html.indexOf('async function loadReactions'));
  // comments are a separate section inserted after .article-body, not part of
  // the trailing extra block (reactions/compare/share stay at the page end)
  assert.match(inject, /commentsBox\.id = 'v3-comments-box'/);
  assert.match(inject, /insertBefore\(commentsBox, articleBody\.nextSibling\)/);
  assert.match(inject, /loadComments\(commentsBox, a\.id\)/);
  const extraHtml = inject.slice(inject.indexOf('extra.innerHTML'), inject.indexOf('page.appendChild(extra)'));
  assert.doesNotMatch(extraHtml, /v3-comments-box/);
  assert.match(extraHtml, /v3-reactions-box/);
});
