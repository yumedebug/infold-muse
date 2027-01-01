// 2027-01-01 night tasks:
//  1. Offline article cache: re-reading refreshes eviction priority.
//  2. INFOLD 3.0 regression wiring (For You / queue / search / v3 routes).
//  3. CSP aggregation exposes last_received_at; stays Report-Only, admin-only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import worker, { adminCspReports, adminSelfCheck } from '../worker/src/index.js';
import { handleV3 } from '../worker/src/v3.js';

const html = readFileSync(new URL('../html/index.html', import.meta.url), 'utf8');
const swSource = readFileSync(new URL('../html/sw.js', import.meta.url), 'utf8');
const indexSource = readFileSync(new URL('../worker/src/index.js', import.meta.url), 'utf8');

// ------------------------------------------------------------------
// 1. Service worker cache priority (fake Cache API, insertion order)
// ------------------------------------------------------------------

function makeSwHarness() {
  const stores = new Map(); // cacheName -> Map(url -> Response)
  const listeners = {};
  let online = true;
  const cacheFor = (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const map = stores.get(name);
    return {
      keys: async () => [...map.keys()].map((url) => ({ url })),
      put: async (req, res) => { map.set(req.url, res); },
      delete: async (req) => map.delete(req.url),
      match: async (req) => map.get(req.url),
      addAll: async () => {},
    };
  };
  const sandbox = {
    console,
    URL,
    Response,
    navigator: { language: 'ja' },
    location: { origin: 'https://infold.f5.si' },
    caches: {
      open: async (name) => cacheFor(name),
      keys: async () => [...stores.keys()],
      delete: async (name) => stores.delete(name),
      match: async (req) => {
        for (const map of stores.values()) {
          if (map.has(req.url)) return map.get(req.url).clone();
        }
        return undefined;
      },
    },
    fetch: async (req) => {
      if (!online) throw new Error('offline');
      return new Response(JSON.stringify({ ok: true, url: req.url }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });
    },
  };
  sandbox.self = sandbox;
  sandbox.addEventListener = (type, fn) => { listeners[type] = fn; };
  sandbox.skipWaiting = async () => {};
  sandbox.clients = { claim: async () => {}, matchAll: async () => [] };
  sandbox.registration = { showNotification: async () => {} };
  vm.createContext(sandbox);
  vm.runInContext(swSource, sandbox);

  const flush = () => new Promise((r) => setTimeout(r, 20));
  const get = async (path) => {
    const req = { method: 'GET', mode: 'cors', url: `https://infold.f5.si${path}` };
    let responded;
    listeners.fetch({ request: req, respondWith: (p) => { responded = p; } });
    const res = await responded;
    await flush(); // let the background cache put/trim settle
    return res;
  };
  const articleIds = () => [...(stores.get('infold-articles-v2') || new Map()).keys()]
    .map((u) => Number(u.match(/\/api\/articles\/(\d+)$/)[1]));
  return { get, articleIds, setOnline: (v) => { online = v; } };
}

test('sw: re-reading an article moves it to newest, so trim evicts others first', async () => {
  const sw = makeSwHarness();
  for (let id = 1; id <= 30; id += 1) await sw.get(`/api/articles/${id}`);
  assert.equal(sw.articleIds().length, 30);
  await sw.get('/api/articles/1'); // re-read the oldest
  await sw.get('/api/articles/31'); // forces one eviction
  const ids = sw.articleIds();
  assert.equal(ids.length, 30);
  assert.ok(ids.includes(1), 're-read article survives');
  assert.ok(!ids.includes(2), 'next-oldest is evicted instead');
  assert.equal(ids[ids.length - 1], 31);
});

test('sw: offline cache hit also refreshes eviction priority', async () => {
  const sw = makeSwHarness();
  for (let id = 1; id <= 30; id += 1) await sw.get(`/api/articles/${id}`);
  sw.setOnline(false);
  const res = await sw.get('/api/articles/1'); // served from cache
  assert.equal(res.status, 200);
  sw.setOnline(true);
  await sw.get('/api/articles/31');
  const ids = sw.articleIds();
  assert.ok(ids.includes(1), 'offline re-read survives');
  assert.ok(!ids.includes(2));
});

// ------------------------------------------------------------------
// 2. INFOLD 3.0 regression wiring
// ------------------------------------------------------------------

test('foryou: route, ranking inputs and reason labels are wired', () => {
  assert.match(html, /path === '\/foryou'\) return renderForYou\(app\)/);
  assert.match(html, /async function renderForYou\(app\)/);
  assert.match(html, /loadQueue\(\)/);
  assert.match(html, /よくブックマークする分野/);
  assert.match(html, /よく読む分野/);
  assert.match(html, /read\.has\(Number\(a\.id\)\)\) score -= 35/);
});

test('read-later queue: storage key, cap, page and unread toggle are wired', () => {
  assert.match(html, /const QUEUE_KEY = 'infold_queue'/);
  assert.match(html, /list\.slice\(0, 200\)/);
  assert.match(html, /function renderQueue\(app\)/);
  assert.match(html, /queue-unread-toggle/);
  assert.match(html, /data-queue=/);
  assert.match(html, /cacheArticleForOffline/);
});

test('advanced search: page calls /api/v3/search with filter params', () => {
  assert.match(html, /path === '\/search'\) return renderSearch\(app, query\)/);
  assert.match(html, /api\.get\('\/api\/v3\/search\?' \+ sp\.toString\(\)\)/);
});

test('v3 routes: wrong method is 405, missing DB is 503, unknown is null', async () => {
  const url = new URL('https://infold.f5.si/api/v3/digest');
  const post = new Request(url, { method: 'POST' });
  const res405 = await handleV3(post, { DB: {} }, url, '/api/v3/digest', 'POST');
  assert.equal(res405.status, 405);
  const get = new Request(url);
  const res503 = await handleV3(get, {}, url, '/api/v3/digest', 'GET');
  assert.equal(res503.status, 503);
  assert.equal((await res503.json()).error, 'db_not_configured');
  const unknown = await handleV3(get, { DB: {} }, url, '/api/v3/nope', 'GET');
  assert.equal(unknown, null);
});

// ------------------------------------------------------------------
// 3. CSP last received time
// ------------------------------------------------------------------

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch { /* older Node: DB tests skipped below */ }
const dbTest = DatabaseSync
  ? test
  : (name, fn) => test(name, { skip: 'node:sqlite unavailable' }, fn);

function d1Double(sqlite) {
  const norm = (v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v);
  const wrap = (sql, params) => ({
    bind: (...args) => wrap(sql, args),
    first: async () => sqlite.prepare(sql).get(...params.map(norm)) ?? null,
    all: async () => ({ results: sqlite.prepare(sql).all(...params.map(norm)) }),
    run: async () => {
      const r = sqlite.prepare(sql).run(...params.map(norm));
      return { success: true, meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) } };
    },
  });
  return { prepare: (sql) => wrap(sql, []) };
}

function cspEnv(rows) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`CREATE TABLE csp_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL, created_at TEXT NOT NULL)`);
  const insert = sqlite.prepare('INSERT INTO csp_reports (body, created_at) VALUES (?, ?)');
  for (const [body, at] of rows) insert.run(body, at);
  return { DB: d1Double(sqlite) };
}

const cspBody = (directive, blocked) => JSON.stringify([{
  body: { effectiveDirective: directive, blockedURL: blocked },
}]);

dbTest('csp reports: last_received_at is the newest report time', async () => {
  const env = cspEnv([
    [cspBody('script-src', 'https://evil.example/x.js'), '2026-12-31T00:00:00.000Z'],
    [cspBody('img-src', 'https://cdn.example/a.png'), '2027-01-01T10:00:00.000Z'],
  ]);
  const res = await adminCspReports(env);
  const body = await res.json();
  assert.equal(body.report_rows, 2);
  assert.equal(body.violations, 2);
  assert.equal(body.last_received_at, '2027-01-01T10:00:00.000Z');
});

dbTest('csp reports: no reports yet -> last_received_at null', async () => {
  const res = await adminCspReports(cspEnv([]));
  const body = await res.json();
  assert.equal(body.report_rows, 0);
  assert.equal(body.last_received_at, null);
});

dbTest('self-check csp: counts plus last_received_at, mode stays report-only', async () => {
  const env = cspEnv([
    [cspBody('script-src', 'https://evil.example/x.js'), new Date().toISOString()],
  ]);
  const res = await adminSelfCheck(env);
  const body = await res.json();
  assert.equal(body.csp.ok, true);
  assert.equal(body.csp.total, 1);
  assert.equal(body.csp.recent_24h, 1);
  assert.ok(body.csp.last_received_at, 'last_received_at present');
  assert.equal(body.csp.mode, 'report-only');
});

test('csp endpoints require admin auth (401 when logged out)', async () => {
  const env = {
    MAINTENANCE_MODE: 'false',
    BILLING_ENABLED: 'false',
    DB: { prepare: () => ({ first: async () => null, all: async () => ({ results: [] }) }) },
    ASSETS: { fetch: async () => new Response('<html></html>', { status: 200 }) },
  };
  for (const path of ['/api/admin/csp-reports', '/api/admin/self-check']) {
    const res = await worker.fetch(new Request(`https://infold.f5.si${path}`), env, {});
    assert.equal(res.status, 401, path);
  }
});

test('csp stays report-only and admin UI shows last received time', () => {
  assert.match(indexSource, /headers\.set\('Content-Security-Policy-Report-Only', CSP_REPORT_ONLY\)/);
  assert.doesNotMatch(indexSource, /headers\.set\('Content-Security-Policy',/);
  assert.match(html, /CSP最終受信/);
  assert.match(html, /r\.csp\.last_received_at/);
});
