// INFOLD: source trust (corrections / link check), push follows, topic bundle.
import { nowISO } from './util.js';

// ---- text sanitizing (mojibake / lone surrogates / XML-invalid controls) ----
// Slicing by UTF-16 units can split a surrogate pair (emoji etc.) and the
// lone half encodes as U+FFFD in feeds. Always slice by code point.
export function safeSlice(value, max) {
  return [...String(value == null ? '' : value)].slice(0, max).join('');
}
export function sanitizeText(value) {
  return String(value == null ? '' : value)
    .replace(/\uFFFD/g, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/g, '')
    .replace(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
}

let tablesReady = null;
export function ensureFeatureTables(env) {
  if (!tablesReady) {
    tablesReady = (async () => {
      await env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS article_corrections (
           id INTEGER PRIMARY KEY AUTOINCREMENT,
           article_id INTEGER NOT NULL,
           note TEXT NOT NULL DEFAULT '',
           created_at TEXT NOT NULL
         )`
      ).run();
      await env.DB.prepare(
        'CREATE INDEX IF NOT EXISTS idx_article_corrections_article ON article_corrections (article_id, id)'
      ).run();
      await env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS push_follows (
           key TEXT PRIMARY KEY,
           keywords TEXT NOT NULL DEFAULT '[]',
           categories TEXT NOT NULL DEFAULT '[]',
           updated_at TEXT
         )`
      ).run();
    })().catch((err) => { tablesReady = null; throw err; });
  }
  return tablesReady;
}

// ---- 1. source link check ----
// Dead = missing/invalid URL, or definitive 404/410. Bot blocks (403/429),
// 5xx and network errors are NOT treated as dead, so a publisher blocking
// Workers cannot stall the 3x/day pipeline.
export async function checkSourceAlive(url) {
  const u = String(url || '').trim();
  if (!/^https?:\/\//i.test(u)) return { ok: false, reason: 'missing_source', status: 0 };
  let parsed;
  try { parsed = new URL(u); } catch { return { ok: false, reason: 'invalid_source', status: 0 }; }
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host === '[::1]' ||
      /^(127\.|10\.|192\.168\.|169\.254\.)/.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host)) {
    return { ok: false, reason: 'invalid_source', status: 0 };
  }
  try {
    const resp = await fetch(u, {
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,*/*',
        Range: 'bytes=0-1023',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(8000),
    });
    if (resp.status === 404 || resp.status === 410) {
      return { ok: false, reason: 'source_link_dead', status: resp.status };
    }
    return { ok: true, reason: 'alive', status: resp.status };
  } catch {
    return { ok: true, reason: 'unverifiable', status: 0 };
  }
}

export async function recordCorrection(env, articleId, note) {
  try {
    await ensureFeatureTables(env);
    await env.DB.prepare(
      'INSERT INTO article_corrections (article_id, note, created_at) VALUES (?, ?, ?)'
    ).bind(articleId, String(note || '').slice(0, 500), nowISO()).run();
  } catch { /* best effort */ }
}

export async function listCorrections(env, articleId) {
  try {
    await ensureFeatureTables(env);
    const rows = await env.DB.prepare(
      'SELECT note, created_at FROM article_corrections WHERE article_id = ? ORDER BY id ASC LIMIT 50'
    ).bind(articleId).all();
    return rows.results || [];
  } catch { return []; }
}

// ---- 2. push follows ----
export function normalizeFollows(input) {
  const clean = (arr, max, len) => [...new Set(
    (Array.isArray(arr) ? arr : String(arr || '').split(/[,\n、]/))
      .map((s) => String(s || '').trim().slice(0, len))
      .filter(Boolean)
  )].slice(0, max);
  return {
    keywords: clean(input?.keywords, 20, 50),
    // Dedupe again after lowercasing so 'AI' and 'ai' collapse to one.
    categories: [...new Set(clean(input?.categories, 20, 50).map((s) => s.toLowerCase()))],
  };
}

async function followKey(kind, identifier) {
  const bytes = new TextEncoder().encode(`${kind}:${identifier}`);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function saveFollows(env, kind, identifier, input) {
  const follows = normalizeFollows(input);
  await ensureFeatureTables(env);
  const key = await followKey(kind, identifier);
  await env.DB.prepare(
    `INSERT INTO push_follows (key, keywords, categories, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET keywords = excluded.keywords,
       categories = excluded.categories, updated_at = excluded.updated_at`
  ).bind(key, JSON.stringify(follows.keywords), JSON.stringify(follows.categories), nowISO()).run();
  return follows;
}

export async function deleteFollows(env, kind, identifier) {
  try {
    await ensureFeatureTables(env);
    await env.DB.prepare('DELETE FROM push_follows WHERE key = ?')
      .bind(await followKey(kind, identifier)).run();
  } catch { /* best effort */ }
}

// Map identifier -> follows, for a batch of endpoints/tokens.
export async function loadFollows(env, kind, identifiers) {
  const map = new Map();
  try {
    await ensureFeatureTables(env);
    const keys = await Promise.all(identifiers.map((id) => followKey(kind, id)));
    const byKey = new Map(keys.map((k, i) => [k, identifiers[i]]));
    // Chunk IN() to stay well under D1 parameter limits.
    for (let i = 0; i < keys.length; i += 50) {
      const chunk = keys.slice(i, i + 50);
      const rows = await env.DB.prepare(
        `SELECT key, keywords, categories FROM push_follows WHERE key IN (${chunk.map(() => '?').join(',')})`
      ).bind(...chunk).all();
      for (const row of rows.results || []) {
        let keywords = [], categories = [];
        try { keywords = JSON.parse(row.keywords || '[]'); } catch { keywords = []; }
        try { categories = JSON.parse(row.categories || '[]'); } catch { categories = []; }
        map.set(byKey.get(row.key), normalizeFollows({ keywords, categories }));
      }
    }
  } catch { /* no follows table yet: everyone gets everything */ }
  return map;
}

// Empty follows = receive all (back compat). Otherwise category OR keyword.
export function articleMatchesFollows(article, follows) {
  if (!follows || (!follows.keywords.length && !follows.categories.length)) return true;
  if (follows.categories.includes(String(article.category || '').toLowerCase())) return true;
  if (!follows.keywords.length) return false;
  const hay = `${article.title || ''} ${article.description || ''} ${article.content || ''} ${article.source_name || ''}`.toLowerCase();
  return follows.keywords.some((k) => hay.includes(k.toLowerCase()));
}

// ---- 3. topic bundle ----
const STOP = new Set(['する', 'した', 'して', 'ある', 'いる', 'なる', 'れる', 'こと', 'もの', 'ため', 'これ', 'それ', 'から', 'まで', 'より', 'など', '発表', '公開', '開始', '対応', '搭載', 'the', 'and', 'for', 'with', 'new', 'news']);
export function topicTokens(text) {
  const s = String(text || '').normalize('NFKC');
  const tokens = new Set();
  for (const m of s.matchAll(/[A-Za-z][A-Za-z0-9.+#-]{1,30}/g)) {
    const w = m[0].toLowerCase().replace(/[.-]+$/, '');
    if (w.length >= 2 && !STOP.has(w)) tokens.add(w);
  }
  for (const m of s.matchAll(/[ァ-ヶー]{3,20}/g)) {
    if (!STOP.has(m[0])) tokens.add(m[0]);
  }
  for (const m of s.matchAll(/[\u4e00-\u9fff]{2,6}/g)) {
    // Kanji runs: keep 2-4 char windows so compounds still overlap.
    const run = m[0];
    if (run.length <= 4) { if (!STOP.has(run)) tokens.add(run); }
    else for (let i = 0; i + 2 <= run.length; i++) {
      const w = run.slice(i, i + 2);
      if (!STOP.has(w)) tokens.add(w);
    }
  }
  return tokens;
}

export function scoreTopic(article, candidate) {
  const a = topicTokens(`${article.title} ${article.description || ''}`);
  const b = topicTokens(`${candidate.title} ${candidate.description || ''}`);
  let score = 0;
  const shared = [];
  // Distinctive = latin / katakana proper-noun-like tokens. Generic kanji
  // bigrams (脆弱性, 認証, 開発...) alone must not bundle unrelated stories.
  const GENERIC = new Set(['ai', 'it', 'cve', 'cvss', 'api', 'sdk', 'gpu', 'cpu', 'os', 'pc', 'web', 'app', 'コード', 'モデル', 'データ', 'サービス', 'システム', 'ユーザー', 'リリース', 'アップデート']);
  let distinctive = 0;
  for (const t of a) if (b.has(t)) {
    const isDistinctive = t.length >= 3 && !GENERIC.has(t) &&
      (/^[a-z0-9.+#-]+$/.test(t) || /^[ァ-ヶー]+$/.test(t));
    if (isDistinctive) distinctive += 1;
    score += isDistinctive ? 4 : 1;
    shared.push(t);
  }
  if (article.category && article.category === candidate.category) score += 1;
  return { score, shared, distinctive };
}

// Short "what changed since the previous article on this topic" line.
export function topicChange(current, previous) {
  if (!previous) return '';
  const cur = topicTokens(`${current.title} ${current.description || ''}`);
  const prev = topicTokens(`${previous.title} ${previous.description || ''}`);
  const added = [...cur].filter((t) => !prev.has(t) && t.length >= 3).slice(0, 4);
  const base = `前回は「${String(previous.title || '').slice(0, 60)}」。今回は「${String(current.title || '').slice(0, 60)}」`;
  return added.length ? `${base}で、新たに ${added.join('・')} が焦点になっている` : `${base}と続報が出ている`;
}
