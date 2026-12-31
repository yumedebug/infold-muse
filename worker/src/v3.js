// ============================================================
// INFOLD 3.0 backend (worker/src/v3.js)
//
// Public API   : /api/v3/*        -> handleV3()
// Admin API    : /api/admin/v3/*  -> handleAdminV3()
//                /api/admin/comments*
// Tables       : comments / comment_reports / reactions
//                (migrations/0008_v3.sql; ensureV3Tables() creates the
//                identical schema at runtime, following the existing
//                ensureViewTables / ensureFeatureTables convention)
//
// The caller (worker/src/index.js) has already enforced CSRF for
// non-GET /api/v3/* requests and admin authentication + CSRF for
// /api/admin/* before delegating here. POST bodies are JSON.
//
// Reader emails are never returned by any endpoint in this module.
// ============================================================

import { json, readBodyJson, clampInt, nowISO, jstDateStr } from './util.js';
import { getSessionReader } from './reader-auth.js';
import { scoreTopic, sanitizeText, safeSlice } from './features.js';

const SITE_ORIGIN = 'https://infold.f5.si';
const COMMENT_MAX = 150; // code points
const COMMENT_RATE_LIMIT = 5; // posts per reader per window
const COMMENT_RATE_WINDOW_MS = 10 * 60 * 1000;
const REPORT_RATE_LIMIT = 20; // reports per reader per hour
const REACTION_RATE_LIMIT = 60; // new reactions per identity per hour
const RATE_WINDOW_MS = 60 * 60 * 1000;
const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

// Reaction kinds are stable keys only (no emoji); the frontend maps
// them to labels/icons. REACTION_LABELS is the canonical JA wording.
export const REACTION_KINDS = Object.freeze(['like', 'insight', 'surprise']);
export const REACTION_LABELS = Object.freeze({
  like: 'いいね',
  insight: '学び',
  surprise: '驚き',
});

// ------------------------------------------------------------------
// Pure helpers (exported for tests)
// ------------------------------------------------------------------

/** Escape a value for XML text/attribute contexts (SVG, OPML). */
export function escapeXml(value) {
  return sanitizeText(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// Minimal NG-word list for comments. Matching is done on an NFKC,
// lower-cased, separator-stripped form so "死 ね" / "ＦＵＣＫ" style
// evasions are caught too. Deliberately short: ordinary criticism
// (バカ etc.) is not blocked, only direct abuse / threats.
const NG_WORDS = [
  '死ね', '死んでしまえ', '殺す', '殺してやる', '殺してあげる',
  'クソ野郎', 'くそ野郎', 'fuck', 'shit', 'bitch', 'asshole',
];

function normalizeForNgCheck(text) {
  return String(text || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s　・.,、。!！?？\-_~〜'"「」『』()（）[\]]+/g, '');
}

/**
 * Validate a comment body.
 * -> { ok: true, body } | { ok: false, error: 'empty'|'too_long'|'ng_word' }
 * Length is counted in code points (an emoji counts as 1).
 */
export function validateCommentBody(text) {
  if (typeof text !== 'string') return { ok: false, error: 'empty' };
  const body = sanitizeText(text).trim();
  if (!body) return { ok: false, error: 'empty' };
  if ([...body].length > COMMENT_MAX) return { ok: false, error: 'too_long' };
  const normalized = normalizeForNgCheck(body);
  if (NG_WORDS.some((w) => normalized.includes(normalizeForNgCheck(w)))) {
    return { ok: false, error: 'ng_word' };
  }
  return { ok: true, body };
}

// Display width estimate for SVG title wrapping: full-width = 1,
// half-width = 0.55. Good enough for a share card.
function charWidth(ch) {
  const cp = ch.codePointAt(0);
  if (cp < 0x1100) return 0.55;
  if (
    (cp >= 0x1100 && cp <= 0x115f) || // Hangul Jamo
    (cp >= 0x2e80 && cp <= 0xa4cf) || // CJK radicals..Yi
    (cp >= 0xac00 && cp <= 0xd7a3) || // Hangul syllables
    (cp >= 0xf900 && cp <= 0xfaff) || // CJK compat ideographs
    (cp >= 0xfe30 && cp <= 0xfe6f) || // CJK compat forms
    (cp >= 0xff00 && cp <= 0xff60) || // fullwidth forms
    (cp >= 0x1f300 && cp <= 0x1faff) || // emoji
    (cp >= 0x20000 && cp <= 0x3fffd)
  ) return 1;
  return 0.55;
}

const NO_LINE_START = new Set([...'、。,.!?！？）)]」』・ーぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮ%％:：;；']);

function wrapText(text, maxWidth, maxLines) {
  const chars = [...String(text || '').replace(/\s+/g, ' ').trim()];
  const lines = [];
  let line = '';
  let width = 0;
  for (const ch of chars) {
    const w = charWidth(ch);
    if (line && width + w > maxWidth && !NO_LINE_START.has(ch)) {
      lines.push(line.trim());
      if (lines.length >= maxLines) { line = ''; width = 0; break; }
      line = ch === ' ' ? '' : ch;
      width = ch === ' ' ? 0 : w;
    } else {
      line += ch;
      width += w;
    }
  }
  if (line.trim() && lines.length < maxLines) lines.push(line.trim());
  // Truncated (did not consume every char): mark with an ellipsis.
  const consumed = lines.join('').replace(/\s/g, '').length;
  const total = chars.join('').replace(/\s/g, '').length;
  if (lines.length && consumed < total) {
    lines[lines.length - 1] = `${safeSlice(lines[lines.length - 1], 60).replace(/…$/, '')}…`;
  }
  return lines.length ? lines : ['INFOLD'];
}

/**
 * 1200x630 share-card SVG for an article.
 * Brand: green #83C441 on black #101114, green square + black bold "N"
 * (the fixed INFOLD icon). All article text is XML-escaped.
 */
export function buildShareCardSvg(article) {
  const a = article || {};
  const title = sanitizeText(a.title || 'INFOLD').trim() || 'INFOLD';
  const titleLines = wrapText(title, 17.5, 4);
  const fontSize = titleLines.length <= 2 ? 60 : titleLines.length === 3 ? 52 : 46;
  const lineHeight = Math.round(fontSize * 1.35);
  const titleY = 250;
  const titleSvg = titleLines
    .map((line, i) =>
      `<text x="80" y="${titleY + i * lineHeight}" font-family="'Hiragino Kaku Gothic ProN','Noto Sans JP','Segoe UI',Arial,sans-serif" font-size="${fontSize}" font-weight="700" fill="#FFFFFF">${escapeXml(line)}</text>`)
    .join('\n  ');
  const meta = [a.category, a.source_name]
    .map((v) => sanitizeText(v || '').trim())
    .filter(Boolean)
    .join('  |  ');
  const date = /^\d{4}-\d{2}-\d{2}/.test(String(a.published_at || ''))
    ? String(a.published_at).slice(0, 10)
    : '';
  const descLines = a.description ? wrapText(sanitizeText(a.description), 44, 2) : [];
  const descY = titleY + titleLines.length * lineHeight + 34;
  const descSvg = descLines
    .map((line, i) =>
      `<text x="80" y="${descY + i * 36}" font-family="'Hiragino Kaku Gothic ProN','Noto Sans JP','Segoe UI',Arial,sans-serif" font-size="26" fill="#B9BDC4">${escapeXml(line)}</text>`)
    .join('\n  ');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" role="img" aria-label="${escapeXml(safeSlice(title, 80))}">
  <rect width="1200" height="630" fill="#101114"/>
  <rect x="0" y="0" width="1200" height="10" fill="#83C441"/>
  <rect x="80" y="64" width="72" height="72" rx="14" fill="#83C441"/>
  <text x="116" y="118" text-anchor="middle" font-family="'Segoe UI',Arial,sans-serif" font-size="52" font-weight="800" fill="#101114">N</text>
  <text x="172" y="114" font-family="'Segoe UI',Arial,sans-serif" font-size="40" font-weight="800" letter-spacing="6" fill="#FFFFFF">INFOLD</text>
  ${meta ? `<text x="1120" y="114" text-anchor="end" font-family="'Hiragino Kaku Gothic ProN','Noto Sans JP','Segoe UI',Arial,sans-serif" font-size="26" fill="#83C441">${escapeXml(safeSlice(meta, 48))}</text>` : ''}
  ${titleSvg}
  ${descSvg}
  <rect x="80" y="556" width="1040" height="2" fill="#2A2C31"/>
  <text x="80" y="596" font-family="'Segoe UI',Arial,sans-serif" font-size="24" fill="#8A8F98">infold.f5.si</text>
  ${date ? `<text x="1120" y="596" text-anchor="end" font-family="'Segoe UI',Arial,sans-serif" font-size="24" fill="#8A8F98">${escapeXml(date)}</text>` : ''}
</svg>`;
}

function decodeXmlEntities(s) {
  return String(s || '')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => {
      const cp = parseInt(h, 16);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, d) => {
      const cp = parseInt(d, 10);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function safeHttpUrl(value) {
  const v = decodeXmlEntities(value).trim();
  if (!/^https?:\/\//i.test(v) || v.length > 2048) return '';
  try {
    const u = new URL(v);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return v;
  } catch {
    return '';
  }
}

/**
 * Parse an OPML document into feed outlines.
 * -> [{ title, xmlUrl, htmlUrl }] (only outlines with an http(s) xmlUrl,
 * de-duplicated by xmlUrl, capped at 500).
 */
export function parseOpml(text) {
  const src = String(text || '').slice(0, 2 * 1024 * 1024);
  const feeds = [];
  const seen = new Set();
  const outlineRe = /<outline\b([^>]*?)\/?>/gi;
  let m;
  while ((m = outlineRe.exec(src)) !== null && feeds.length < 500) {
    const attrs = {};
    const attrRe = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let am;
    while ((am = attrRe.exec(m[1])) !== null) {
      attrs[am[1].toLowerCase()] = am[2] !== undefined ? am[2] : am[3];
    }
    const xmlUrl = safeHttpUrl(attrs.xmlurl || '');
    if (!xmlUrl || seen.has(xmlUrl)) continue;
    seen.add(xmlUrl);
    const title = sanitizeText(decodeXmlEntities(attrs.title || attrs.text || ''))
      .replace(/\s+/g, ' ')
      .trim();
    feeds.push({
      title: safeSlice(title, 200) || xmlUrl,
      xmlUrl,
      htmlUrl: safeHttpUrl(attrs.htmlurl || ''),
    });
  }
  return feeds;
}

// ------------------------------------------------------------------
// Schema
// ------------------------------------------------------------------

const V3_TABLE_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS comments (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     article_id INTEGER NOT NULL,
     reader_id INTEGER NOT NULL,
     body TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'published'
       CHECK (status IN ('published', 'hidden')),
     created_at TEXT NOT NULL,
     updated_at TEXT,
     FOREIGN KEY (article_id) REFERENCES articles(id) ON DELETE CASCADE,
     FOREIGN KEY (reader_id) REFERENCES readers(id) ON DELETE CASCADE
   )`,
  'CREATE INDEX IF NOT EXISTS idx_comments_article_status ON comments (article_id, status, id)',
  'CREATE INDEX IF NOT EXISTS idx_comments_reader_created ON comments (reader_id, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_comments_status_id ON comments (status, id DESC)',
  `CREATE TABLE IF NOT EXISTS comment_reports (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     comment_id INTEGER NOT NULL,
     reader_id INTEGER NOT NULL,
     reason TEXT NOT NULL DEFAULT '',
     created_at TEXT NOT NULL,
     UNIQUE (comment_id, reader_id),
     FOREIGN KEY (comment_id) REFERENCES comments(id) ON DELETE CASCADE,
     FOREIGN KEY (reader_id) REFERENCES readers(id) ON DELETE CASCADE
   )`,
  'CREATE INDEX IF NOT EXISTS idx_comment_reports_comment ON comment_reports (comment_id)',
  `CREATE TABLE IF NOT EXISTS reactions (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     article_id INTEGER NOT NULL,
     kind TEXT NOT NULL CHECK (kind IN ('like', 'insight', 'surprise')),
     reader_id INTEGER,
     anon_key TEXT,
     created_at TEXT NOT NULL,
     CHECK ((reader_id IS NOT NULL AND anon_key IS NULL)
         OR (reader_id IS NULL AND anon_key IS NOT NULL)),
     UNIQUE (article_id, kind, reader_id),
     UNIQUE (article_id, kind, anon_key),
     FOREIGN KEY (article_id) REFERENCES articles(id) ON DELETE CASCADE,
     FOREIGN KEY (reader_id) REFERENCES readers(id) ON DELETE CASCADE
   )`,
  'CREATE INDEX IF NOT EXISTS idx_reactions_article_kind ON reactions (article_id, kind)',
  'CREATE INDEX IF NOT EXISTS idx_reactions_reader ON reactions (reader_id, article_id)',
  'CREATE INDEX IF NOT EXISTS idx_reactions_anon ON reactions (anon_key, article_id)',
];

// Memoized per D1 binding (a fresh binding / test double re-runs it).
const v3TablesReady = new WeakMap();
export function ensureV3Tables(env) {
  const db = env && env.DB;
  if (!db) return Promise.reject(new Error('db_not_configured'));
  let ready = v3TablesReady.get(db);
  if (!ready) {
    ready = (async () => {
      for (const sql of V3_TABLE_STATEMENTS) {
        await db.prepare(sql).run();
      }
    })().catch((err) => {
      v3TablesReady.delete(db);
      throw err;
    });
    v3TablesReady.set(db, ready);
  }
  return ready;
}

// ------------------------------------------------------------------
// Internal helpers
// ------------------------------------------------------------------

const ARTICLE_SUMMARY_COLUMNS =
  'id, title, description, thumbnail, category, source_name, published_at';

function articleSummary(row) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title || '',
    description: row.description || '',
    thumbnail: row.thumbnail || '',
    category: row.category || '',
    source_name: row.source_name || '',
    published_at: row.published_at || null,
  };
}

async function allRows(env, sql, params = []) {
  const res = await env.DB.prepare(sql).bind(...params).all();
  return res.results || [];
}

// Best-effort variant for optional tables (article_views etc.).
async function allRowsOrEmpty(env, sql, params = []) {
  try {
    return await allRows(env, sql, params);
  } catch {
    return [];
  }
}

async function firstRow(env, sql, params = []) {
  return env.DB.prepare(sql).bind(...params).first();
}

// DB timestamps are UTC ISO strings (nowISO) or naive
// 'YYYY-MM-DD HH:mm:ss' (also UTC). Parse both as UTC instants.
function parseDbDate(value) {
  if (!value) return null;
  let s = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(s)) s = `${s.replace(' ', 'T')}Z`;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

// JST wall-clock parts of an instant (JST has no DST: shift +9h, read UTC).
function jstHourOf(date) {
  return new Date(date.getTime() + 9 * 60 * 60 * 1000).getUTCHours();
}

function slotLabel(publishedAt) {
  const d = parseDbDate(publishedAt);
  if (!d) return null;
  const h = jstHourOf(d);
  if (h < 10) return '朝';
  if (h < 15) return '昼';
  return '夜';
}

// UTC instant bounds [start, end) of a JST calendar day 'YYYY-MM-DD'.
function jstDayBoundsUtc(dateStr) {
  const [y, mo, d] = dateStr.split('-').map(Number);
  const start = Date.UTC(y, mo - 1, d) - 9 * 60 * 60 * 1000;
  return {
    start: new Date(start).toISOString(),
    end: new Date(start + 24 * 60 * 60 * 1000).toISOString(),
  };
}

function isValidDateStr(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, mo, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

async function sessionReaderOrNull(env, request) {
  try {
    return await getSessionReader(env, request);
  } catch {
    return null;
  }
}

async function anonKey(request) {
  const ip =
    request.headers.get('CF-Connecting-IP') ||
    String(request.headers.get('X-Forwarded-For') || '').split(',')[0].trim() ||
    '';
  // IP only: including the User-Agent let anyone mint unlimited
  // identities by rotating UA strings. Shared-NAT users share one
  // identity, which is the safer side for reaction counts.
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`infold-v3-anon|${ip}`)
  );
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function publishedArticle(env, id, columns = ARTICLE_SUMMARY_COLUMNS) {
  return firstRow(
    env,
    `SELECT ${columns} FROM articles WHERE id = ? AND status = 'published'`,
    [id]
  ).catch(() => null);
}

// ------------------------------------------------------------------
// Public: digest / curation / search / sources / OPML
// ------------------------------------------------------------------

async function digestToday(env) {
  const { start, end } = jstDayBoundsUtc(jstDateStr());
  // datetime() normalizes ISO and naive-UTC timestamps alike.
  const inToday =
    "status = 'published' AND published_at IS NOT NULL " +
    'AND datetime(published_at) >= datetime(?) AND datetime(published_at) < datetime(?)';
  let rows = await allRows(
    env,
    `SELECT ${ARTICLE_SUMMARY_COLUMNS} FROM articles
      WHERE ${inToday} AND is_automated = 1
      ORDER BY datetime(published_at) ASC, id ASC LIMIT 3`,
    [start, end]
  );
  if (rows.length < 3) {
    // Supplement with the rest of today's published articles
    // (featured first, then newest), keeping chronological order overall.
    const seen = new Set(rows.map((r) => r.id));
    const fill = await allRows(
      env,
      `SELECT ${ARTICLE_SUMMARY_COLUMNS} FROM articles
        WHERE ${inToday}
        ORDER BY featured DESC, datetime(published_at) DESC, id DESC LIMIT 12`,
      [start, end]
    );
    for (const r of fill) {
      if (rows.length >= 3) break;
      if (!seen.has(r.id)) rows.push(r);
    }
    rows.sort((a, b) =>
      String(a.published_at || '').localeCompare(String(b.published_at || '')) || a.id - b.id
    );
  }
  return rows.map((r) => ({ ...articleSummary(r), slot: slotLabel(r.published_at) }));
}

async function digestWeek(env) {
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const where =
    "a.status = 'published' AND a.published_at IS NOT NULL " +
    'AND datetime(a.published_at) >= datetime(?)';
  // Prefer view counts; article_views may not exist yet on a fresh DB.
  let rows = await allRowsOrEmpty(
    env,
    `SELECT ${ARTICLE_SUMMARY_COLUMNS.split(', ').map((c) => `a.${c}`).join(', ')}
       FROM articles a LEFT JOIN article_views v ON v.article_id = a.id
      WHERE ${where}
      ORDER BY COALESCE(v.count, 0) DESC, a.featured DESC,
               datetime(a.published_at) DESC, a.id DESC
      LIMIT 10`,
    [since]
  );
  if (!rows.length) {
    rows = await allRows(
      env,
      `SELECT ${ARTICLE_SUMMARY_COLUMNS} FROM articles a
        WHERE ${where}
        ORDER BY a.featured DESC, datetime(a.published_at) DESC, a.id DESC
        LIMIT 10`,
      [since]
    );
  }
  return rows.map(articleSummary);
}

async function handleDigest(env, url) {
  const range = url.searchParams.get('range') || 'today';
  if (range !== 'today' && range !== 'week') {
    return json({ error: 'invalid_range' }, 400);
  }
  const articles = range === 'today' ? await digestToday(env) : await digestWeek(env);
  return json({ range, articles });
}

async function handleCuration(env) {
  const { start, end } = jstDayBoundsUtc(jstDateStr());
  let today = await allRows(
    env,
    `SELECT ${ARTICLE_SUMMARY_COLUMNS} FROM articles
      WHERE status = 'published' AND published_at IS NOT NULL
        AND datetime(published_at) >= datetime(?) AND datetime(published_at) < datetime(?)
      ORDER BY featured DESC, datetime(published_at) DESC, id DESC LIMIT 6`,
    [start, end]
  );
  if (today.length < 6) {
    const seen = new Set(today.map((r) => r.id));
    const fill = await allRows(
      env,
      `SELECT ${ARTICLE_SUMMARY_COLUMNS} FROM articles
        WHERE status = 'published'
        ORDER BY featured DESC, datetime(published_at) DESC, id DESC LIMIT 12`
    );
    for (const r of fill) {
      if (today.length >= 6) break;
      if (!seen.has(r.id)) today.push(r);
    }
  }

  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  let weeklyPopular = await allRowsOrEmpty(
    env,
    `SELECT ${ARTICLE_SUMMARY_COLUMNS.split(', ').map((c) => `a.${c}`).join(', ')}
       FROM articles a JOIN article_views v ON v.article_id = a.id
      WHERE a.status = 'published' AND a.published_at IS NOT NULL
        AND datetime(a.published_at) >= datetime(?)
      ORDER BY v.count DESC, datetime(a.published_at) DESC, a.id DESC
      LIMIT 6`,
    [since]
  );
  if (!weeklyPopular.length) {
    weeklyPopular = await allRows(
      env,
      `SELECT ${ARTICLE_SUMMARY_COLUMNS} FROM articles
        WHERE status = 'published'
        ORDER BY datetime(published_at) DESC, id DESC LIMIT 6`
    );
  }

  const special = await allRows(
    env,
    `SELECT ${ARTICLE_SUMMARY_COLUMNS} FROM articles
      WHERE status = 'published' AND LOWER(category) = 'ai'
      ORDER BY datetime(published_at) DESC, id DESC LIMIT 6`
  );

  return json({
    today: today.map(articleSummary),
    weeklyPopular: weeklyPopular.map(articleSummary),
    special: special.map(articleSummary),
  });
}

async function handleSearch(env, url) {
  const q = String(url.searchParams.get('q') || '').trim();
  const source = String(url.searchParams.get('source') || '').trim();
  const category = String(url.searchParams.get('category') || '').trim();
  const from = String(url.searchParams.get('from') || '').trim();
  const to = String(url.searchParams.get('to') || '').trim();
  if (q.length > 200) return json({ error: 'query_too_long' }, 400);
  if (source.length > 200 || category.length > 100) {
    return json({ error: 'invalid_filter' }, 400);
  }
  if (from && !isValidDateStr(from)) return json({ error: 'invalid_from' }, 400);
  if (to && !isValidDateStr(to)) return json({ error: 'invalid_to' }, 400);
  if (from && to && from > to) return json({ error: 'invalid_range' }, 400);
  const limit = clampInt(url.searchParams.get('limit'), 1, 50, 20);

  const conds = ["status = 'published'"];
  const params = [];
  if (q) {
    // Neutralize LIKE wildcards so % / _ / \ are matched literally.
    const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    conds.push(
      "(title LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\')"
    );
    params.push(like, like, like);
  }
  if (source) {
    conds.push('source_name = ?');
    params.push(source);
  }
  if (category) {
    conds.push('category = ?');
    params.push(category);
  }
  // from/to are JST calendar days, both inclusive.
  if (from) {
    conds.push('published_at IS NOT NULL AND datetime(published_at) >= datetime(?)');
    params.push(jstDayBoundsUtc(from).start);
  }
  if (to) {
    conds.push('published_at IS NOT NULL AND datetime(published_at) < datetime(?)');
    params.push(jstDayBoundsUtc(to).end);
  }
  const where = conds.join(' AND ');
  const countRow = await firstRow(
    env,
    `SELECT COUNT(*) AS total FROM articles WHERE ${where}`,
    params
  );
  const rows = await allRows(
    env,
    `SELECT ${ARTICLE_SUMMARY_COLUMNS}, featured FROM articles
      WHERE ${where}
      ORDER BY datetime(published_at) DESC, featured DESC, id DESC
      LIMIT ?`,
    [...params, limit]
  );
  return json({
    articles: rows.map((r) => ({ ...articleSummary(r), featured: r.featured ? 1 : 0 })),
    total: Number(countRow?.total) || 0,
  });
}

async function sourceCounts(env) {
  const rows = await allRowsOrEmpty(
    env,
    `SELECT source_name AS name, COUNT(*) AS count FROM articles
      WHERE status = 'published' AND source_name IS NOT NULL AND TRIM(source_name) != ''
      GROUP BY source_name
      ORDER BY count DESC, name ASC LIMIT 200`
  );
  return rows.map((r) => ({ name: r.name, count: Number(r.count) || 0 }));
}

async function handleSources(env) {
  return json({ sources: await sourceCounts(env) });
}

async function handleOpml(env) {
  const sources = await sourceCounts(env);
  // Existing feed route is /rss.xml (plus /category/:slug/rss.xml).
  // Per-source outlines use /rss.xml?source=<name>; note the current
  // rssResponse() ignores the source parameter, so until it learns to
  // filter, those outlines resolve to the full feed.
  const outlines = [
    `    <outline text="INFOLD" title="INFOLD" type="rss" xmlUrl="${escapeXml(`${SITE_ORIGIN}/rss.xml`)}" htmlUrl="${escapeXml(`${SITE_ORIGIN}/`)}"/>`,
    ...sources.map((s) => {
      const xmlUrl = `${SITE_ORIGIN}/rss.xml?source=${encodeURIComponent(s.name)}`;
      const label = `INFOLD | ${s.name}`;
      return `    <outline text="${escapeXml(label)}" title="${escapeXml(label)}" type="rss" xmlUrl="${escapeXml(xmlUrl)}" htmlUrl="${escapeXml(`${SITE_ORIGIN}/`)}"/>`;
    }),
  ];
  const body =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<opml version="2.0">\n` +
    `  <head>\n    <title>INFOLD feeds</title>\n  </head>\n` +
    `  <body>\n${outlines.join('\n')}\n  </body>\n</opml>\n`;
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/x-opml; charset=utf-8',
      'Content-Disposition': 'attachment; filename="infold.opml"',
      'Cache-Control': 'public, max-age=3600',
    },
  });
}

async function handleOpmlImport(request) {
  const body = await readBodyJson(request);
  if (!body || typeof body.opml !== 'string') {
    return json({ error: 'invalid_opml' }, 400);
  }
  if (body.opml.length > 1024 * 1024) return json({ error: 'opml_too_large' }, 413);
  // Parsed only; persisting subscriptions is the client's job.
  return json({ feeds: parseOpml(body.opml) });
}

// ------------------------------------------------------------------
// Public: comments / reports / reactions / share card / compare
// ------------------------------------------------------------------

function commentView(row) {
  return {
    id: row.id,
    body: row.body,
    author: row.author && String(row.author).trim() ? String(row.author).trim() : '読者',
    created_at: row.created_at,
  };
}

function pageParams(url) {
  return {
    limit: clampInt(url?.searchParams.get('limit'), 1, 200, 200),
    offset: clampInt(url?.searchParams.get('offset'), 0, 100000, 0),
  };
}

async function handleListComments(request, env, articleId, url) {
  const article = await publishedArticle(env, articleId, 'id');
  if (!article) return json({ error: 'not_found' }, 404);
  await ensureV3Tables(env);
  const { limit, offset } = pageParams(url);
  const totalRow = await firstRow(
    env,
    `SELECT COUNT(*) AS c FROM comments
      WHERE article_id = ? AND status = 'published'`,
    [articleId]
  );
  const total = Number(totalRow?.c) || 0;
  const rows = await allRows(
    env,
    `SELECT c.id, c.body, c.created_at, r.name AS author
       FROM comments c LEFT JOIN readers r ON r.id = c.reader_id
      WHERE c.article_id = ? AND c.status = 'published'
      ORDER BY c.id ASC LIMIT ? OFFSET ?`,
    [articleId, limit, offset]
  );
  const reader = await sessionReaderOrNull(env, request);
  return json({
    comments: rows.map(commentView),
    total,
    limit,
    offset,
    nextOffset: offset + rows.length < total ? offset + rows.length : null,
    turnstileSiteKey: env.TURNSTILE_SITE_KEY || null,
    // Posting needs both a login and a configured Turnstile secret
    // (the POST endpoint fails closed with 503 without one).
    canPost: Boolean(reader && env.TURNSTILE_SECRET_KEY),
  });
}

async function verifyTurnstile(env, token, request) {
  if (!token || typeof token !== 'string' || token.length > 2048) return false;
  const form = new URLSearchParams();
  form.set('secret', env.TURNSTILE_SECRET_KEY);
  form.set('response', token);
  const ip = request.headers.get('CF-Connecting-IP');
  if (ip) form.set('remoteip', ip);
  try {
    const resp = await fetch(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    if (!resp.ok) return false;
    const data = await resp.json().catch(() => null);
    return Boolean(data && data.success === true);
  } catch {
    return false;
  }
}

async function handlePostComment(request, env, articleId) {
  const reader = await sessionReaderOrNull(env, request);
  if (!reader) return json({ error: 'login_required' }, 401);
  const article = await publishedArticle(env, articleId, 'id');
  if (!article) return json({ error: 'not_found' }, 404);

  const body = await readBodyJson(request);
  const validated = validateCommentBody(body?.body);
  if (!validated.ok) return json({ error: validated.error }, 400);

  // Fail closed: without a Turnstile secret, comments stay read-only.
  if (!env.TURNSTILE_SECRET_KEY) {
    return json({ error: 'turnstile_not_configured' }, 503);
  }

  await ensureV3Tables(env);
  if (!(await verifyTurnstile(env, body?.turnstileToken, request))) {
    return json({ error: 'turnstile_failed' }, 403);
  }

  // Atomic rate limit: the count check and the insert are one
  // statement, so parallel posts cannot slip past the limit
  // between a separate COUNT and INSERT.
  const createdAt = nowISO();
  const since = new Date(Date.now() - COMMENT_RATE_WINDOW_MS).toISOString();
  const res = await env.DB.prepare(
    `INSERT INTO comments (article_id, reader_id, body, status, created_at, updated_at)
     SELECT ?, ?, ?, 'published', ?, ?
      WHERE (SELECT COUNT(*) FROM comments
              WHERE reader_id = ? AND datetime(created_at) >= datetime(?)) < ?`
  ).bind(
    articleId, reader.id, validated.body, createdAt, createdAt,
    reader.id, since, COMMENT_RATE_LIMIT
  ).run();
  if (!(Number(res.meta?.changes) > 0)) {
    return json({ error: 'rate_limited' }, 429);
  }
  return json(
    {
      comment: {
        id: Number(res.meta?.last_row_id) || null,
        body: validated.body,
        author: reader.name && String(reader.name).trim() ? String(reader.name).trim() : '読者',
        created_at: createdAt,
      },
    },
    201
  );
}

async function handleReportComment(request, env, commentId) {
  const reader = await sessionReaderOrNull(env, request);
  if (!reader) return json({ error: 'login_required' }, 401);
  await ensureV3Tables(env);
  const comment = await firstRow(
    env,
    'SELECT id, reader_id, status FROM comments WHERE id = ?',
    [commentId]
  );
  if (!comment || comment.status !== 'published') {
    return json({ error: 'not_found' }, 404);
  }
  if (Number(comment.reader_id) === Number(reader.id)) {
    return json({ error: 'own_comment' }, 403);
  }
  const body = await readBodyJson(request);
  const reason = safeSlice(sanitizeText(body?.reason || '').trim(), 200);
  // One report per reader per comment (UNIQUE + OR IGNORE), with an
  // atomic hourly cap so report spam cannot flood moderation.
  const since = new Date(Date.now() - RATE_WINDOW_MS).toISOString();
  const res = await env.DB.prepare(
    `INSERT OR IGNORE INTO comment_reports (comment_id, reader_id, reason, created_at)
     SELECT ?, ?, ?, ?
      WHERE (SELECT COUNT(*) FROM comment_reports
              WHERE reader_id = ? AND datetime(created_at) >= datetime(?)) < ?`
  ).bind(commentId, reader.id, reason, nowISO(), reader.id, since, REPORT_RATE_LIMIT).run();
  if (!(Number(res.meta?.changes) > 0)) {
    const dup = await firstRow(
      env,
      'SELECT id FROM comment_reports WHERE comment_id = ? AND reader_id = ?',
      [commentId, reader.id]
    );
    if (!dup) return json({ error: 'rate_limited' }, 429);
  }
  return json({ ok: true });
}

async function reactionState(env, request, articleId) {
  const countRows = await allRows(
    env,
    `SELECT kind, COUNT(*) AS count FROM reactions
      WHERE article_id = ? GROUP BY kind`,
    [articleId]
  );
  const counts = Object.fromEntries(REACTION_KINDS.map((k) => [k, 0]));
  for (const r of countRows) {
    if (Object.hasOwn(counts, r.kind)) counts[r.kind] = Number(r.count) || 0;
  }
  const reader = await sessionReaderOrNull(env, request);
  const mineRows = reader
    ? await allRows(
        env,
        'SELECT kind FROM reactions WHERE article_id = ? AND reader_id = ?',
        [articleId, reader.id]
      )
    : await allRows(
        env,
        'SELECT kind FROM reactions WHERE article_id = ? AND anon_key = ?',
        [articleId, await anonKey(request)]
      );
  const mineSet = new Set(mineRows.map((r) => r.kind));
  return { counts, mine: REACTION_KINDS.filter((k) => mineSet.has(k)) };
}

async function handleGetReactions(request, env, articleId) {
  const article = await publishedArticle(env, articleId, 'id');
  if (!article) return json({ error: 'not_found' }, 404);
  await ensureV3Tables(env);
  return json(await reactionState(env, request, articleId));
}

async function handlePostReaction(request, env, articleId) {
  const body = await readBodyJson(request);
  const kind = String(body?.kind || body?.type || body?.reaction || '');
  if (!REACTION_KINDS.includes(kind)) return json({ error: 'invalid_kind' }, 400);
  const article = await publishedArticle(env, articleId, 'id');
  if (!article) return json({ error: 'not_found' }, 404);
  await ensureV3Tables(env);

  const reader = await sessionReaderOrNull(env, request);
  const identity = reader
    ? { column: 'reader_id', value: reader.id }
    : { column: 'anon_key', value: await anonKey(request) };
  const existing = await firstRow(
    env,
    `SELECT id FROM reactions
      WHERE article_id = ? AND kind = ? AND ${identity.column} = ?`,
    [articleId, kind, identity.value]
  );
  let active;
  if (existing) {
    await env.DB.prepare('DELETE FROM reactions WHERE id = ?').bind(existing.id).run();
    active = false;
  } else {
    // Atomic hourly cap on new reactions per identity (anon identity
    // is IP-based, so UA rotation cannot bypass it).
    const since = new Date(Date.now() - RATE_WINDOW_MS).toISOString();
    const res = await env.DB.prepare(
      `INSERT OR IGNORE INTO reactions (article_id, kind, ${identity.column}, created_at)
       SELECT ?, ?, ?, ?
        WHERE (SELECT COUNT(*) FROM reactions
                WHERE ${identity.column} = ? AND datetime(created_at) >= datetime(?)) < ?`
    ).bind(articleId, kind, identity.value, nowISO(), identity.value, since, REACTION_RATE_LIMIT).run();
    if (!(Number(res.meta?.changes) > 0)) {
      const raced = await firstRow(
        env,
        `SELECT id FROM reactions
          WHERE article_id = ? AND kind = ? AND ${identity.column} = ?`,
        [articleId, kind, identity.value]
      );
      if (!raced) return json({ error: 'rate_limited' }, 429);
    }
    active = true;
  }
  const state = await reactionState(env, request, articleId);
  return json({ ok: true, kind, active, counts: state.counts, mine: state.mine });
}

async function handleShareCard(env, articleId) {
  const article = await publishedArticle(
    env,
    articleId,
    'id, title, description, category, source_name, published_at'
  );
  if (!article) return json({ error: 'not_found' }, 404);
  return new Response(buildShareCardSvg(article), {
    status: 200,
    headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  });
}

async function handleCompare(env, articleId) {
  const article = await publishedArticle(env, articleId);
  if (!article) return json({ error: 'not_found' }, 404);
  const pool = await allRows(
    env,
    `SELECT ${ARTICLE_SUMMARY_COLUMNS} FROM articles
      WHERE status = 'published' AND id != ?
      ORDER BY datetime(published_at) DESC, id DESC LIMIT 200`,
    [articleId]
  );
  // Same topic-bundle threshold as getArticle in index.js.
  const related = pool
    .map((r) => ({ row: r, ...scoreTopic(article, r) }))
    .filter((r) => r.distinctive >= 1 && r.score >= 6 && r.shared.length >= 2)
    .sort((a, b) => b.score - a.score || b.row.id - a.row.id)
    .slice(0, 10)
    .map((r) => ({
      ...articleSummary(r.row),
      score: r.score,
      shared: r.shared,
    }));
  const bySource = new Map();
  for (const a of [article, ...related]) {
    const name = a.source_name || '不明';
    bySource.set(name, (bySource.get(name) || 0) + 1);
  }
  const sources = [...bySource.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return json({ article: articleSummary(article), related, sources });
}

// ------------------------------------------------------------------
// Admin: analytics / comment moderation
// (admin auth + CSRF already enforced by the caller)
// ------------------------------------------------------------------

async function handleAdminAnalytics(env) {
  // Popular articles by cumulative views (article_views may not exist).
  const popularRows = await allRowsOrEmpty(
    env,
    `SELECT a.id, a.title, a.source_name, a.published_at, v.count AS views
       FROM article_views v JOIN articles a ON a.id = v.article_id
      ORDER BY v.count DESC, a.id DESC LIMIT 10`
  );
  const popular = popularRows.map((r) => ({
    id: r.id,
    title: r.title || '',
    source_name: r.source_name || '',
    published_at: r.published_at || null,
    views: Number(r.views) || 0,
  }));

  // Per-source rollup. Each metric is best-effort so a missing
  // optional table degrades to 0 instead of failing the endpoint.
  const bySource = new Map();
  const bucket = (name) => {
    const key = name || '不明';
    if (!bySource.has(key)) {
      bySource.set(key, { name: key, articles: 0, views: 0, reactions: 0, comments: 0 });
    }
    return bySource.get(key);
  };
  for (const r of await allRowsOrEmpty(
    env,
    `SELECT COALESCE(NULLIF(TRIM(source_name), ''), '不明') AS name,
            COUNT(*) AS articles
       FROM articles WHERE status = 'published'
      GROUP BY name`
  )) {
    bucket(r.name).articles = Number(r.articles) || 0;
  }
  for (const r of await allRowsOrEmpty(
    env,
    `SELECT COALESCE(NULLIF(TRIM(a.source_name), ''), '不明') AS name,
            SUM(v.count) AS views
       FROM article_views v JOIN articles a ON a.id = v.article_id
      GROUP BY name`
  )) {
    bucket(r.name).views = Number(r.views) || 0;
  }
  await ensureV3Tables(env).catch(() => {});
  for (const r of await allRowsOrEmpty(
    env,
    `SELECT COALESCE(NULLIF(TRIM(a.source_name), ''), '不明') AS name,
            COUNT(*) AS reactions
       FROM reactions x JOIN articles a ON a.id = x.article_id
      GROUP BY name`
  )) {
    bucket(r.name).reactions = Number(r.reactions) || 0;
  }
  for (const r of await allRowsOrEmpty(
    env,
    `SELECT COALESCE(NULLIF(TRIM(a.source_name), ''), '不明') AS name,
            COUNT(*) AS comments
       FROM comments c JOIN articles a ON a.id = c.article_id
      GROUP BY name`
  )) {
    bucket(r.name).comments = Number(r.comments) || 0;
  }
  const sources = [...bySource.values()]
    .sort((a, b) => b.articles - a.articles || a.name.localeCompare(b.name))
    .slice(0, 100);

  // Automation success over the last 14 JST days. automation_state
  // keys are 'YYYY-MM-DD#HH' slots (legacy rows: plain 'YYYY-MM-DD').
  const todayJst = jstDateStr();
  const [y, mo, d] = todayJst.split('-').map(Number);
  const cutoff = new Date(Date.UTC(y, mo - 1, d - 13)).toISOString().slice(0, 10);
  const recent = await allRowsOrEmpty(
    env,
    `SELECT date, status, article_id, error, attempt_count, updated_at
       FROM automation_state
      WHERE substr(date, 1, 10) >= ?
      ORDER BY date DESC LIMIT 100`,
    [cutoff]
  );
  const automation = {
    total: recent.length,
    success: recent.filter((r) => r.status === 'success').length,
    failed: recent.filter((r) => r.status === 'failed').length,
    skipped: recent.filter((r) => r.status === 'skipped').length,
    successRate: 0,
    recent: recent.map((r) => ({
      date: r.date,
      status: r.status,
      article_id: r.article_id ?? null,
      error: r.error ?? null,
      attempt_count: Number(r.attempt_count) || 0,
      updated_at: r.updated_at ?? null,
    })),
  };
  const decided = automation.success + automation.failed;
  automation.successRate = decided
    ? Math.round((automation.success / decided) * 1000) / 1000
    : 0;

  return json({ popular, sources, automation });
}

async function handleAdminListComments(env, url) {
  const status = String(url.searchParams.get('status') || '').trim();
  if (status && !['published', 'hidden', 'all'].includes(status)) {
    return json({ error: 'invalid_status' }, 400);
  }
  await ensureV3Tables(env);
  const cond = status && status !== 'all' ? 'WHERE c.status = ?' : '';
  const params = status && status !== 'all' ? [status] : [];
  const { limit, offset } = pageParams(url);
  const totalRow = await firstRow(
    env,
    `SELECT COUNT(*) AS c FROM comments c ${cond}`,
    params
  );
  const total = Number(totalRow?.c) || 0;
  const rows = await allRows(
    env,
    `SELECT c.id, c.article_id, c.reader_id, c.body, c.status, c.created_at,
            a.title AS article_title, r.name AS author,
            (SELECT COUNT(*) FROM comment_reports x WHERE x.comment_id = c.id) AS reports
       FROM comments c
       LEFT JOIN articles a ON a.id = c.article_id
       LEFT JOIN readers r ON r.id = c.reader_id
       ${cond}
      ORDER BY c.id DESC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  return json({
    total,
    limit,
    offset,
    nextOffset: offset + rows.length < total ? offset + rows.length : null,
    comments: rows.map((r) => ({
      id: r.id,
      article_id: r.article_id,
      article_title: r.article_title || '',
      body: r.body,
      status: r.status,
      author: r.author && String(r.author).trim() ? String(r.author).trim() : '読者',
      reader_id: r.reader_id,
      reports: Number(r.reports) || 0,
      created_at: r.created_at,
    })),
  });
}

async function handleAdminDeleteComment(env, commentId) {
  await ensureV3Tables(env);
  const existing = await firstRow(env, 'SELECT id FROM comments WHERE id = ?', [commentId]);
  if (!existing) return json({ error: 'not_found' }, 404);
  // Delete reports explicitly: D1 foreign-key enforcement is not
  // guaranteed, so do not rely on ON DELETE CASCADE alone.
  await env.DB.prepare('DELETE FROM comment_reports WHERE comment_id = ?')
    .bind(commentId)
    .run();
  await env.DB.prepare('DELETE FROM comments WHERE id = ?').bind(commentId).run();
  return json({ ok: true });
}

async function handleAdminHideComment(env, commentId) {
  await ensureV3Tables(env);
  const existing = await firstRow(env, 'SELECT id FROM comments WHERE id = ?', [commentId]);
  if (!existing) return json({ error: 'not_found' }, 404);
  await env.DB.prepare(
    "UPDATE comments SET status = 'hidden', updated_at = ? WHERE id = ?"
  ).bind(nowISO(), commentId).run();
  return json({ ok: true, id: commentId, status: 'hidden' });
}

// ------------------------------------------------------------------
// Routers. Return null when the path is not a v3 route so the caller
// can fall through to its own 404 handling.
// ------------------------------------------------------------------

function normalizePath(path) {
  const p = String(path || '');
  return p.length > 1 ? p.replace(/\/+$/, '') : p;
}

function methodNotAllowed() {
  return json({ error: 'method_not_allowed' }, 405);
}

export async function handleV3(request, env, url, path, method) {
  const p = normalizePath(path);
  const m = method === 'HEAD' ? 'GET' : method;
  try {
    if (p === '/api/v3/opml/import') {
      if (m !== 'POST') return methodNotAllowed();
      return await handleOpmlImport(request);
    }
    const known =
      ['/api/v3/digest', '/api/v3/curation', '/api/v3/search', '/api/v3/sources', '/api/v3/opml'].includes(p) ||
      /^\/api\/v3\/articles\/\d+\/(comments|reactions|compare)$/.test(p) ||
      /^\/api\/v3\/comments\/\d+\/report$/.test(p) ||
      /^\/api\/v3\/share\/\d+\.svg$/.test(p);
    if (!known) return null;
    if (!env || !env.DB) return json({ error: 'db_not_configured' }, 503);

    if (p === '/api/v3/digest') {
      if (m !== 'GET') return methodNotAllowed();
      return await handleDigest(env, url);
    }
    if (p === '/api/v3/curation') {
      if (m !== 'GET') return methodNotAllowed();
      return await handleCuration(env);
    }
    if (p === '/api/v3/search') {
      if (m !== 'GET') return methodNotAllowed();
      return await handleSearch(env, url);
    }
    if (p === '/api/v3/sources') {
      if (m !== 'GET') return methodNotAllowed();
      return await handleSources(env);
    }
    if (p === '/api/v3/opml') {
      if (m !== 'GET') return methodNotAllowed();
      return await handleOpml(env);
    }

    let match = /^\/api\/v3\/articles\/(\d+)\/comments$/.exec(p);
    if (match) {
      const id = Number(match[1]);
      if (m === 'GET') return await handleListComments(request, env, id, url);
      if (m === 'POST') return await handlePostComment(request, env, id);
      return methodNotAllowed();
    }
    match = /^\/api\/v3\/comments\/(\d+)\/report$/.exec(p);
    if (match) {
      if (m !== 'POST') return methodNotAllowed();
      return await handleReportComment(request, env, Number(match[1]));
    }
    match = /^\/api\/v3\/articles\/(\d+)\/reactions$/.exec(p);
    if (match) {
      const id = Number(match[1]);
      if (m === 'GET') return await handleGetReactions(request, env, id);
      if (m === 'POST') return await handlePostReaction(request, env, id);
      return methodNotAllowed();
    }
    match = /^\/api\/v3\/share\/(\d+)\.svg$/.exec(p);
    if (match) {
      if (m !== 'GET') return methodNotAllowed();
      return await handleShareCard(env, Number(match[1]));
    }
    match = /^\/api\/v3\/articles\/(\d+)\/compare$/.exec(p);
    if (match) {
      if (m !== 'GET') return methodNotAllowed();
      return await handleCompare(env, Number(match[1]));
    }
    return null;
  } catch (err) {
    console.error('handleV3 error', p, err);
    return json({ error: 'internal_error' }, 500);
  }
}

export async function handleAdminV3(request, env, url, path, method) {
  const p = normalizePath(path);
  const m = method === 'HEAD' ? 'GET' : method;
  try {
    const known =
      p === '/api/admin/v3/analytics' ||
      p === '/api/admin/comments' ||
      /^\/api\/admin\/comments\/\d+(\/hide)?$/.test(p);
    if (!known) return null;
    if (!env || !env.DB) return json({ error: 'db_not_configured' }, 503);

    if (p === '/api/admin/v3/analytics') {
      if (m !== 'GET') return methodNotAllowed();
      return await handleAdminAnalytics(env);
    }
    if (p === '/api/admin/comments') {
      if (m !== 'GET') return methodNotAllowed();
      return await handleAdminListComments(env, url);
    }
    let match = /^\/api\/admin\/comments\/(\d+)\/hide$/.exec(p);
    if (match) {
      if (m !== 'POST') return methodNotAllowed();
      return await handleAdminHideComment(env, Number(match[1]));
    }
    match = /^\/api\/admin\/comments\/(\d+)$/.exec(p);
    if (match) {
      if (m !== 'DELETE') return methodNotAllowed();
      return await handleAdminDeleteComment(env, Number(match[1]));
    }
    return null;
  } catch (err) {
    console.error('handleAdminV3 error', p, err);
    return json({ error: 'internal_error' }, 500);
  }
}
