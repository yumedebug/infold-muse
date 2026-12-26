// Regression tests for worker/src/features.js pure functions.
// Run: npm test  (node:test, no extra dependencies)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkSourceAlive,
  normalizeFollows,
  articleMatchesFollows,
  topicTokens,
  scoreTopic,
  topicChange,
} from '../worker/src/features.js';

// ---- topicTokens ----
test('topicTokens extracts latin and katakana tokens, lowercased', () => {
  const t = topicTokens('OpenAIがGPT-Adaを発表、エージェント機能を搭載');
  assert.ok(t.has('openai'));
  assert.ok(t.has('gpt-ada'));
  assert.ok(t.has('エージェント'));
});

test('topicTokens drops stopwords and 1-char latin', () => {
  const t = topicTokens('the new AI news for X');
  assert.ok(!t.has('the'));
  assert.ok(!t.has('new'));
  assert.ok(!t.has('news'));
  assert.ok(!t.has('x'));
});

test('topicTokens handles empty/null', () => {
  assert.equal(topicTokens('').size, 0);
  assert.equal(topicTokens(null).size, 0);
  assert.equal(topicTokens(undefined).size, 0);
});

// ---- scoreTopic: generic words alone must not bundle ----
test('scoreTopic: generic terms only (AI/CVE/脆弱性) give distinctive=0', () => {
  const a = { title: 'AIモデルの脆弱性 CVE-2026-0001 が公開', description: '', category: 'security' };
  const b = { title: '別のAIサービスで脆弱性、CVE対応を発表', description: '', category: 'security' };
  const r = scoreTopic(a, b);
  assert.equal(r.distinctive, 0);
});

test('scoreTopic: shared proper noun gives distinctive>=1 and higher score', () => {
  const a = { title: 'OpenAI、GPT-Adaを発表', description: '', category: 'ai' };
  const b = { title: 'OpenAIのGPT-Ada、料金を公開', description: '', category: 'ai' };
  const r = scoreTopic(a, b);
  assert.ok(r.distinctive >= 1);
  assert.ok(r.shared.includes('openai'));
  assert.ok(r.score >= 8);
});

test('scoreTopic: shared katakana proper noun is distinctive', () => {
  const a = { title: 'ジェミニの新機能', description: '', category: 'ai' };
  const b = { title: 'ジェミニ対応アプリ登場', description: '', category: 'apps' };
  const r = scoreTopic(a, b);
  assert.ok(r.distinctive >= 1);
});

test('scoreTopic: unrelated articles score low', () => {
  const a = { title: 'OpenAI、GPT-Adaを発表', description: '', category: 'ai' };
  const b = { title: '新型スマートフォン発売', description: '', category: 'gadgets' };
  const r = scoreTopic(a, b);
  assert.equal(r.distinctive, 0);
  assert.ok(r.score <= 1);
});

// ---- topicChange ----
test('topicChange: no previous article returns empty string', () => {
  assert.equal(topicChange({ title: 'x' }, null), '');
});

test('topicChange: mentions both titles', () => {
  const cur = { title: 'OpenAI GPT-Ada 料金公開', description: '' };
  const prev = { title: 'OpenAI GPT-Ada 発表', description: '' };
  const s = topicChange(cur, prev);
  assert.ok(s.includes('OpenAI GPT-Ada 発表'));
  assert.ok(s.includes('OpenAI GPT-Ada 料金公開'));
});

// ---- normalizeFollows ----
test('normalizeFollows dedupes, trims, lowercases categories', () => {
  const f = normalizeFollows({ keywords: [' OpenAI ', 'OpenAI', '', 'Gemma'], categories: ['AI', 'ai', ' Security '] });
  assert.deepEqual(f.keywords, ['OpenAI', 'Gemma']);
  assert.deepEqual(f.categories, ['ai', 'security']);
});

test('normalizeFollows caps at 20 items and 50 chars', () => {
  const many = Array.from({ length: 30 }, (_, i) => 'kw' + i);
  const f = normalizeFollows({ keywords: many, categories: ['x'.repeat(80)] });
  assert.equal(f.keywords.length, 20);
  assert.equal(f.categories[0].length, 50);
});

test('normalizeFollows accepts comma-separated strings and empty input', () => {
  assert.deepEqual(normalizeFollows({ keywords: 'a,b、c' }).keywords, ['a', 'b', 'c']);
  assert.deepEqual(normalizeFollows(null), { keywords: [], categories: [] });
  assert.deepEqual(normalizeFollows({}), { keywords: [], categories: [] });
});

// ---- articleMatchesFollows ----
const article = { title: 'OpenAI新モデル', description: '説明', content: '本文', source_name: 'Example', category: 'ai' };

test('articleMatchesFollows: unset follows receive everything', () => {
  assert.equal(articleMatchesFollows(article, null), true);
  assert.equal(articleMatchesFollows(article, { keywords: [], categories: [] }), true);
});

test('articleMatchesFollows: category match (case-insensitive)', () => {
  assert.equal(articleMatchesFollows(article, { keywords: [], categories: ['ai'] }), true);
  assert.equal(articleMatchesFollows(article, { keywords: [], categories: ['security'] }), false);
});

test('articleMatchesFollows: keyword match in title, case-insensitive', () => {
  assert.equal(articleMatchesFollows(article, { keywords: ['openai'], categories: [] }), true);
  assert.equal(articleMatchesFollows(article, { keywords: ['存在しない語'], categories: [] }), false);
});

test('articleMatchesFollows: keyword OR category', () => {
  assert.equal(articleMatchesFollows(article, { keywords: ['不一致'], categories: ['ai'] }), true);
});

// ---- checkSourceAlive: network-free cases only ----
test('checkSourceAlive: missing/invalid URL is held', async () => {
  assert.deepEqual(await checkSourceAlive(''), { ok: false, reason: 'missing_source', status: 0 });
  assert.deepEqual(await checkSourceAlive(null), { ok: false, reason: 'missing_source', status: 0 });
  assert.equal((await checkSourceAlive('ftp://example.com/x')).ok, false);
  assert.equal((await checkSourceAlive('not a url')).ok, false);
});

test('checkSourceAlive: localhost / private IPs are held without fetching', async () => {
  for (const u of ['http://localhost/x', 'http://127.0.0.1/x', 'http://10.0.0.1/x',
                   'http://192.168.1.1/x', 'http://172.16.0.1/x', 'http://169.254.1.1/x',
                   'https://foo.local/x']) {
    const r = await checkSourceAlive(u);
    assert.equal(r.ok, false, u);
    assert.equal(r.reason, 'invalid_source', u);
  }
});

// ---- sanitizeText / safeSlice (mojibake regression) ----
import { sanitizeText, safeSlice } from '../worker/src/features.js';
test('sanitizeText drops FFFD, controls, lone surrogates; keeps emoji/Japanese', () => {
  assert.equal(sanitizeText('a�b\u0001c'), 'abc');
  assert.equal(sanitizeText('絵文字😀OK'), '絵文字😀OK');
  assert.equal(sanitizeText('x\uD83D'), 'x');
  assert.equal(sanitizeText('\uDE00y'), 'y');
});
test('safeSlice never splits a surrogate pair (article/371 feed case)', () => {
  const s = 'あ'.repeat(239) + '😀' + 'い'.repeat(10);
  const out = safeSlice(s, 240);
  assert.ok(!/[\uFFFD]/.test(out));
  assert.ok(out.endsWith('😀'));
  assert.equal([...out].length, 240);
});
