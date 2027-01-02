// 2027-01-02 night tasks:
//  1. Self-check reports migration 0007/0008 presence (never throws).
//  2. CSP directive counts (desc) + recent samples in self-check/UI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { adminCspReports, adminSelfCheck, migrationStatus } from '../worker/src/index.js';

const html = readFileSync(new URL('../html/index.html', import.meta.url), 'utf8');
const mig0007 = readFileSync(new URL('../migrations/0007_rss_source_health.sql', import.meta.url), 'utf8');
const mig0008 = readFileSync(new URL('../migrations/0008_v3.sql', import.meta.url), 'utf8');

let DatabaseSync = null;
try { ({ DatabaseSync } = await import('node:sqlite')); } catch { /* skip below */ }
const dbTest = DatabaseSync ? test : (name, fn) => test(name, { skip: 'node:sqlite unavailable' }, fn);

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

const cspBody = (directive, blocked) => JSON.stringify([{ body: { effectiveDirective: directive, blockedURL: blocked } }]);

function envWith({ migrations = false, cspRows = [] } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`CREATE TABLE csp_reports (id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL, created_at TEXT NOT NULL)`);
  if (migrations) { sqlite.exec(mig0007); sqlite.exec(mig0008); }
  const insert = sqlite.prepare('INSERT INTO csp_reports (body, created_at) VALUES (?, ?)');
  for (const [body, at] of cspRows) insert.run(body, at);
  return { DB: d1Double(sqlite) };
}

dbTest('migrations: applied when 0007+0008 schema present', async () => {
  const m = await migrationStatus(envWith({ migrations: true }));
  assert.equal(m['0007'].applied, true);
  assert.equal(m['0008'].applied, true);
  assert.equal(m['0007'].checks['table:rss_source_health'], true);
  assert.equal(m['0008'].checks['column:comments.status'], true);
});

dbTest('migrations: missing schema -> not applied, no throw', async () => {
  const m = await migrationStatus(envWith());
  assert.equal(m['0007'].applied, false);
  assert.equal(m['0008'].applied, false);
  assert.equal(m['0007'].checks['table:rss_source_health'], false);
  const broken = await migrationStatus({ DB: { prepare: () => { throw new Error('no db'); } } });
  assert.equal(broken['0007'].applied, false);
  assert.equal(broken['0008'].applied, false);
});

dbTest('self-check: migrations + csp by_directive desc + samples', async () => {
  const now = new Date().toISOString();
  const env = envWith({
    migrations: true,
    cspRows: [
      [cspBody('img-src', 'https://cdn.example/a.png?x=1'), now],
      [cspBody('script-src', 'https://evil.example/x.js'), now],
      [cspBody('script-src', 'https://evil.example/y.js'), now],
    ],
  });
  const body = await (await adminSelfCheck(env)).json();
  assert.equal(body.migrations.ok, true);
  assert.equal(body.migrations['0007'].applied, true);
  assert.equal(body.migrations['0008'].applied, true);
  assert.equal(body.csp.ok, true);
  assert.deepEqual(Object.entries(body.csp.by_directive), [['script-src', 2], ['img-src', 1]]);
  assert.equal(body.csp.recent_samples.length, 3);
  assert.equal(body.csp.recent_samples[0].directive, 'script-src');
  assert.ok(!body.csp.recent_samples.some((s) => s.blocked.includes('?')), 'query stripped');
  // existing fields kept
  assert.equal(body.csp.total, 3);
  assert.equal(body.csp.mode, 'report-only');
});

dbTest('csp zero reports: empty aggregates, no error', async () => {
  const body = await (await adminCspReports(envWith())).json();
  assert.equal(body.violations, 0);
  assert.deepEqual(body.by_directive, {});
  assert.deepEqual(body.recent, []);
  const self = await (await adminSelfCheck(envWith())).json();
  assert.deepEqual(self.csp.by_directive, {});
  assert.deepEqual(self.csp.recent_samples, []);
  assert.equal(self.migrations['0007'].applied, false);
});

test('admin UI shows directive counts, samples and migration state', () => {
  assert.match(html, /CSP directive別/);
  assert.match(html, /r\.csp\.by_directive/);
  assert.match(html, /CSP直近サンプル/);
  assert.match(html, /migration 0007/);
  assert.match(html, /migration 0008/);
  assert.match(html, /適用済み/);
  assert.match(html, /未適用/);
});
