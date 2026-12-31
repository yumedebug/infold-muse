// Tests for admin reader password reset.
// Run: node --test tests/reader-password-reset.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resetReaderPassword, loginReader, meReader } from '../worker/src/reader-auth.js';
import { hashPassword, sha256hex } from '../worker/src/auth.js';
import worker from '../worker/src/index.js';

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch { /* older Node: DB tests skipped below */ }
const dbTest = DatabaseSync
  ? test
  : (name, fn) => test(name, { skip: 'node:sqlite unavailable' }, fn);

function d1Double(sqlite) {
  const wrap = (sql, params) => ({
    bind: (...args) => wrap(sql, args),
    first: async () => sqlite.prepare(sql).get(...params) ?? null,
    all: async () => ({ results: sqlite.prepare(sql).all(...params) }),
    run: async () => {
      const r = sqlite.prepare(sql).run(...params);
      return { success: true, meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) } };
    },
  });
  return { prepare: (sql) => wrap(sql, []) };
}

async function makeEnv() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE readers (
      id INTEGER PRIMARY KEY, email TEXT, password_hash TEXT, name TEXT DEFAULT '',
      created_at TEXT, updated_at TEXT);
    CREATE TABLE reader_sessions (
      id TEXT PRIMARY KEY, reader_id INTEGER, token_hash TEXT, expires_at TEXT,
      created_at TEXT);
    CREATE TABLE users (
      id INTEGER PRIMARY KEY, email TEXT, name TEXT, role TEXT, password_hash TEXT);
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY, user_id INTEGER, token_hash TEXT, expires_at TEXT);
  `);
  sqlite.prepare('INSERT INTO readers (id, email, password_hash, name) VALUES (1, ?, ?, ?)')
    .run('dev@example.com', await hashPassword('old-password-1'), 'Dev');
  const token = 'old-reader-token';
  sqlite.prepare('INSERT INTO reader_sessions (id, reader_id, token_hash, expires_at) VALUES (?, 1, ?, ?)')
    .run('sess-1', await sha256hex(token), new Date(Date.now() + 86400000).toISOString());
  return { env: { DB: d1Double(sqlite) }, sqlite, readerCookie: `infold_reader_session=${token}` };
}

const req = (body, headers = {}) => new Request('https://infold.f5.si/api/admin/readers/reset-password', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify(body),
});

dbTest('reset: new password logs in, old password and old session are dead', async () => {
  const { env, sqlite, readerCookie } = await makeEnv();
  const res = await resetReaderPassword(env, req({ email: ' Dev@Example.com ', password: 'new-password-2' }));
  assert.equal(res.status, 200);
  const stored = sqlite.prepare('SELECT password_hash FROM readers WHERE id = 1').get().password_hash;
  assert.match(stored, /^pbkdf2\$100000\$/);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM reader_sessions').get().c, 0);

  const me = await meReader(env, new Request('https://infold.f5.si/api/auth/me', { headers: { Cookie: readerCookie } }));
  assert.equal((await me.json()).user, null);

  const loginReq = (password) => new Request('https://infold.f5.si/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'dev@example.com', password }),
  });
  assert.equal((await loginReader(env, loginReq('old-password-1'))).status, 401);
  assert.equal((await loginReader(env, loginReq('new-password-2'))).status, 200);
});

dbTest('reset: unknown email 404, short password 400, bad email 400', async () => {
  const { env } = await makeEnv();
  assert.equal((await resetReaderPassword(env, req({ email: 'nobody@example.com', password: 'long-enough-1' }))).status, 404);
  assert.equal((await resetReaderPassword(env, req({ email: 'dev@example.com', password: 'short' }))).status, 400);
  assert.equal((await resetReaderPassword(env, req({ email: 'not-an-email', password: 'long-enough-1' }))).status, 400);
});

dbTest('reset route: unauthenticated admin request is 401 and changes nothing', async () => {
  const { env, sqlite } = await makeEnv();
  const before = sqlite.prepare('SELECT password_hash FROM readers WHERE id = 1').get().password_hash;
  const res = await worker.fetch(
    req({ email: 'dev@example.com', password: 'new-password-2' }, { 'X-Requested-With': 'XMLHttpRequest' }),
    env, { waitUntil() {} }
  );
  assert.equal(res.status, 401);
  assert.equal(sqlite.prepare('SELECT password_hash FROM readers WHERE id = 1').get().password_hash, before);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS c FROM reader_sessions').get().c, 1);
});

test('admin UI has reader reset panel with password input', () => {
  const html = readFileSync(new URL('../html/index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('id="reader-reset-panel"'));
  assert.ok(html.includes('id="rr-password" type="password"'));
  assert.ok(html.includes('/api/admin/readers/reset-password'));
});
