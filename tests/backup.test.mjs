import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  candidateSourceBucket, isExportableSettingKey, chunkArray, adminBackup,
} from '../worker/src/index.js';

test('candidateSourceBucket maps known feeds', () => {
  assert.equal(candidateSourceBucket('GIGAZINE'), 'GIGAZINE');
  assert.equal(candidateSourceBucket('GIZMODO Japan'), 'GIZMODO');
  assert.equal(candidateSourceBucket('ITFIS'), 'ITFIS');
  assert.equal(candidateSourceBucket('OpenAI'), 'OpenAI');
  assert.equal(candidateSourceBucket('Google News'), 'Google News');
  assert.equal(candidateSourceBucket('Something'), 'other');
  assert.equal(candidateSourceBucket(''), 'other');
});

test('candidateSourceBucket uses the Google News redirect host', () => {
  assert.equal(
    candidateSourceBucket('ITmedia', 'https://news.google.com/rss/articles/abc'),
    'Google News');
  assert.equal(
    candidateSourceBucket('GIGAZINE', 'https://gigazine.net/news/20261229-x/'),
    'GIGAZINE');
});

test('backup settings are allowlisted, not denylisted', () => {
  for (const k of ['automation_enabled', 'openrouter_enabled', 'openrouter_model',
    'openrouter_daily_limit', 'openrouter_auto_generate', 'openrouter_auto_publish'])
    assert.equal(isExportableSettingKey(k), true, k);
  for (const k of ['openrouter_api_key', 'access_key', 'signing_key', 'vapid_private_key',
    'stripe_secret', 'admin_password', 'push_token', 'webhook_url', 'site_name', ''])
    assert.equal(isExportableSettingKey(k), false, k);
});

test('chunkArray stays under D1 bind limits', () => {
  const chunks = chunkArray(Array.from({ length: 250 }, (_, i) => i), 50);
  assert.deepEqual(chunks.map((c) => c.length), [50, 50, 50, 50, 50]);
  assert.deepEqual(chunkArray([], 50), []);
});

function fakeEnv({ articleCount = 250, failOn = '' } = {}) {
  const queries = [];
  const articles = Array.from({ length: articleCount }, (_, i) => ({ id: i + 1, title: 't' + i }));
  const stmt = (sql) => ({
    bind: (...args) => ({
      all: async () => {
        queries.push({ sql, args });
        if (failOn && sql.includes(failOn)) throw new Error('boom ' + failOn);
        if (sql.includes('FROM articles')) return { results: articles.slice(args[1], args[1] + args[0]) };
        if (sql.includes('article_corrections'))
          return { results: args.map((id) => ({ id: id * 10, article_id: id, note: 'n', created_at: 'x' })) };
        if (sql.includes('FROM categories')) return { results: [{ id: 1, slug: 'ai' }] };
        if (sql.includes('FROM settings')) return { results: [
          { key: 'automation_enabled', value: '1' },
          { key: 'openrouter_api_key', value: 'SECRET' },
          { key: 'access_key', value: 'SECRET2' },
          { key: 'signing_key', value: 'SECRET3' },
        ] };
        return { results: [] };
      },
      first: async () => ({ c: articleCount }),
    }),
    all: async () => stmt(sql).bind().all(),
    first: async () => ({ c: articleCount }),
  });
  return { env: { DB: { prepare: stmt } }, queries };
}

test('adminBackup chunks corrections and excludes non-allowlisted settings', async () => {
  const { env, queries } = fakeEnv();
  const res = await adminBackup(env, new URL('https://infold.f5.si/api/admin/backup?limit=250'));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.articles.length, 250);
  assert.equal(body.articles[249].corrections.length, 1);
  assert.deepEqual(body.settings, { automation_enabled: '1' });
  const corr = queries.filter((q) => q.sql.includes('article_corrections'));
  assert.equal(corr.length, 5);
  assert.ok(corr.every((q) => q.args.length <= 50));
});

test('adminBackup fails explicitly instead of returning partial data', async () => {
  const { env } = fakeEnv({ failOn: 'FROM categories' });
  const res = await adminBackup(env, new URL('https://infold.f5.si/api/admin/backup'));
  assert.equal(res.status, 500);
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.equal(body.error, 'backup_failed');
});

const html = readFileSync(new URL('../html/index.html', import.meta.url), 'utf8');

test('no category is embedded into an inline onerror handler', () => {
  assert.equal(html.includes('__infoldImgFail(this,'), false);
  assert.ok(html.includes('data-img-cat='));
});

function loadSanitize() {
  const start = html.indexOf('function sanitizeImportedSettings(raw) {');
  const end = html.indexOf('function importChoiceDialog() {');
  assert.ok(start >= 0 && end > start);
  const code = html.slice(start, end);
  const CATEGORY_FALLBACK_NAMES = { ai: [], it: [], other: [] };
  const state = { categories: [{ slug: 'ai' }, { slug: 'custom-cat' }] };
  return new Function('CATEGORY_FALLBACK_NAMES', 'state', code + '; return sanitizeImportedSettings;')(
    CATEGORY_FALLBACK_NAMES, state);
}

test('sanitizeImportedSettings allowlists bookmark category (XSS payload)', () => {
  const sanitize = loadSanitize();
  const out = sanitize({
    type: 'infold-reader-settings', version: 1,
    bookmarks: [
      { id: 1, title: 'x', category: "a');alert(1);//", thumbnail: 'https://invalid.example/x.png' },
      { id: 2, title: 'y', category: 'AI' },
      { id: 3, title: 'z', category: 'custom-cat' },
    ],
    follows: { keywords: [], categories: [] },
  });
  assert.deepEqual(out.bookmarks.map((b) => b.category), ['other', 'ai', 'custom-cat']);
});

test('sanitizeImportedSettings matches server follow limits and lowercases categories', () => {
  const sanitize = loadSanitize();
  const out = sanitize({
    type: 'infold-reader-settings', version: 1, bookmarks: [],
    follows: {
      keywords: Array.from({ length: 30 }, (_, i) => 'k' + i),
      categories: ['AI', 'ai', 'Web', "bad'cat", ...Array.from({ length: 30 }, (_, i) => 'c' + i)],
    },
  });
  assert.equal(out.follows.keywords.length, 20);
  assert.equal(out.follows.categories.length, 20);
  assert.deepEqual(out.follows.categories.slice(0, 2), ['ai', 'web']);
  assert.ok(!out.follows.categories.some((c) => c.includes("'")));
});
