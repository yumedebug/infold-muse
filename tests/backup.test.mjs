import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  candidateSourceBucket, isExportableSettingKey, chunkArray, adminBackup,
  CANDIDATE_LAST_SYNCED_SQL,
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
  // DB error text stays in the server log, not in the response.
  assert.equal(body.detail, undefined);
  assert.ok(!JSON.stringify(body).includes('boom'));
});

test('last_synced_at normalizes mixed timestamp formats before MAX', () => {
  // ISO 'T...Z' rows and SQLite 'YYYY-MM-DD HH:MM:SS' rows must be
  // compared as times, not strings, and returned in one ISO form.
  assert.ok(CANDIDATE_LAST_SYNCED_SQL.includes(
    'MAX(datetime(COALESCE(updated_at, created_at)))'));
  assert.ok(CANDIDATE_LAST_SYNCED_SQL.includes("strftime('%Y-%m-%dT%H:%M:%fZ'"));
});

const html = readFileSync(new URL('../html/index.html', import.meta.url), 'utf8');

test('no category is embedded into an inline onerror handler', () => {
  assert.equal(html.includes('__infoldImgFail(this,'), false);
  assert.ok(html.includes('data-img-cat='));
});

function loadImportHelpers() {
  const start = html.indexOf('function sanitizeImportedSettings(raw) {');
  const end = html.indexOf('function importChoiceDialog() {');
  assert.ok(start >= 0 && end > start);
  const code = html.slice(start, end);
  const CATEGORY_FALLBACK_NAMES = { ai: [], it: [], other: [] };
  const state = { categories: [{ slug: 'ai' }, { slug: 'custom-cat' }] };
  return new Function('CATEGORY_FALLBACK_NAMES', 'state',
    code + '; return { sanitizeImportedSettings, mergeImportedSettings };')(
    CATEGORY_FALLBACK_NAMES, state);
}

function loadSanitize() {
  return loadImportHelpers().sanitizeImportedSettings;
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

test('sanitizeImportedSettings counts items over the limit (overwrite notice)', () => {
  const sanitize = loadSanitize();
  const out = sanitize({
    type: 'infold-reader-settings', version: 1,
    bookmarks: [
      ...Array.from({ length: 205 }, (_, i) => ({ id: i + 1, title: 't' + i })),
      { id: 1, title: 'duplicate does not count' },
      { id: -3, title: 'invalid does not count' },
    ],
    follows: {
      keywords: Array.from({ length: 25 }, (_, i) => 'k' + i),
      categories: Array.from({ length: 23 }, (_, i) => 'c' + i),
    },
  });
  assert.equal(out.bookmarks.length, 200);
  assert.equal(out.follows.keywords.length, 20);
  assert.equal(out.follows.categories.length, 20);
  assert.equal(out.truncatedCount, 5 + 5 + 3);
});

test('mergeImportedSettings keeps existing bookmark metadata and counts drops', () => {
  const { mergeImportedSettings } = loadImportHelpers();
  const curBm = [{ id: 1, title: 'existing' }, { id: 2, title: 'keep' }];
  const data = {
    bookmarks: [{ id: 1, title: 'imported copy' }, { id: 3, title: 'new' }],
    follows: { keywords: ['a'], categories: [] },
    truncatedCount: 4,
  };
  const merged = mergeImportedSettings(curBm, { keywords: ['b'], categories: [] }, data);
  assert.deepEqual(merged.bookmarks.map((b) => b.title), ['existing', 'keep', 'new']);
  assert.equal(merged.truncatedCount, 4);

  const many = mergeImportedSettings(
    Array.from({ length: 199 }, (_, i) => ({ id: i + 1, title: 'cur' + i })),
    { keywords: [], categories: [] },
    { bookmarks: [{ id: 1000 }, { id: 1001 }, { id: 1002 }],
      follows: { keywords: [], categories: [] }, truncatedCount: 0 });
  assert.equal(many.bookmarks.length, 200);
  assert.equal(many.truncatedCount, 2);
});

test('import reports truncation count and server sync failure separately', () => {
  for (const key of ['settings.importTruncated', 'settings.importSyncFailed',
    'settings.importTruncatedSyncFailed', 'notifications.followSyncFailed'])
    assert.ok(html.includes("'" + key + "':"), key);
  assert.ok(html.includes("t('settings.importTruncated', { n: truncatedCount })"));
  assert.ok(html.includes("t('settings.importTruncatedSyncFailed', { n: truncatedCount })"));
  assert.ok(html.includes('let syncFailed = false;'));
  assert.ok(html.includes('catch (_) { syncFailed = true; }'));
});

test('syncFollows rejects on server failure and on local save failure', async () => {
  const start = html.indexOf('async function syncFollows(follows) {');
  const end = html.indexOf('function noticeListItems(');
  assert.ok(start >= 0 && end > start);
  const code = html.slice(start, end);
  const load = (writeFollows, getPushSubscription, api) =>
    new Function('writeFollows', 'getPushSubscription', 'api',
      code + '; return syncFollows;')(writeFollows, getPushSubscription, api);
  const follows = { keywords: ['a'], categories: [] };

  const serverFails = load(() => true,
    async () => ({ toJSON: () => ({ endpoint: 'https://push.example/x' }) }),
    { post: async () => { throw new Error('HTTP 500'); } });
  await assert.rejects(serverFails(follows), /HTTP 500/);

  const localFails = load(() => false, async () => null, { post: async () => {} });
  await assert.rejects(localFails(follows), /local_save_failed/);

  // No push subscription means there is nothing to sync, not a failure.
  const noSub = load(() => true, async () => null,
    { post: async () => { throw new Error('must not be called'); } });
  await noSub(follows);
});

test('old-format import keeps current read articles and text size (null = keep)', () => {
  const { sanitizeImportedSettings, mergeImportedSettings } = loadImportHelpers();
  const old = sanitizeImportedSettings({
    type: 'infold-reader-settings', version: 1, bookmarks: [],
    follows: { keywords: [], categories: [] },
  });
  assert.equal(old.read_articles, null);
  assert.equal(old.article_text_size, null);
  const invalid = sanitizeImportedSettings({
    type: 'infold-reader-settings', version: 1, bookmarks: [],
    follows: { keywords: [], categories: [] }, article_text_size: 'huge',
  });
  assert.equal(invalid.article_text_size, null);
  const explicit = sanitizeImportedSettings({
    type: 'infold-reader-settings', version: 1, bookmarks: [],
    follows: { keywords: [], categories: [] },
    read_articles: [], article_text_size: 'large',
  });
  assert.deepEqual(explicit.read_articles, []);
  assert.equal(explicit.article_text_size, 'large');
  const merged = mergeImportedSettings([], { keywords: [], categories: [] }, old,
    [{ id: 7, read_at: 'x' }], 'xlarge');
  assert.deepEqual(merged.read_articles.map((r) => r.id), [7]);
  assert.equal(merged.article_text_size, 'xlarge');
  // Overwrite path in the page must also keep current values on null.
  assert.ok(html.includes('data.read_articles == null ? curRead : data.read_articles'));
  assert.ok(html.includes('data.article_text_size || curArticleTextSize'));
});

test('import save rolls back all keys on failure', () => {
  assert.ok(html.includes('const backup = writes.map'));
  assert.ok(html.includes('localStorage.removeItem(key)'));
});
