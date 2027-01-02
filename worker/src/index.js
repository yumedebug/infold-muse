// ============================================================
// INFOLD News - Cloudflare Worker entry
//
// Handles:
//   - public APIs      /api/articles, /api/articles/:id, /api/categories, /api/search
//   - image serving    /api/images/:key  (R2)
//   - admin APIs       /api/admin/*      (session-protected)
//   - static assets    env.ASSETS with index.html SPA fallback
//   - cron trigger     scheduled()  -> handleScheduled()
// ============================================================

import { json, clampInt, nowISO, readBodyJson, slugify, isSecureRequest, jstNow, jstDateStr, parseTimestamp, normalizeTimestamp } from './util.js';
import { OG_IMAGES } from './og-images.js';
import { OGP_PNG_B64, FAVICON_ICO_B64, ICON_PNG_B64 } from './brand-images.js';
import {
  verifyPassword,
  createSession,
  deleteSession,
  requireAdmin,
  cookieHeader,
  clearCookieHeader,
  readCookie,
  COOKIE_NAME,
} from './auth.js';
import {
  handleScheduled,
  getAutomationStatus,
  setAutomationEnabled,
  runAutomationNow,
} from './automation.js';
import {
  registerReader,
  loginReader,
  logoutReader,
  meReader,
  resetReaderPassword,
  requestPasswordReset,
  confirmPasswordReset,
} from './reader-auth.js';
import {
  awardArticlePoints,
  spendPointsForAdFree,
  getAdFreeStatus,
  createRedeemCodes,
  listRedeemCodes,
  redeemCode,
  getPointHistory,
  getPointsSummary,
  requireReader,
} from './points.js';
import { createPointCheckout, handleStripeWebhook } from './billing.js';
import {
  registerPushDevice,
  unregisterPushDevice,
  handlePushNotifications,
  notifyArticlePublished,
} from './push.js';
import {
  getWebPushPublicKey,
  registerWebPushSubscription,
  unregisterWebPushSubscription,
  handleWebPushNotifications,
  sendTestWebPush,
  broadcastWebPush,
  notifyArticlePublishedWeb,
} from './webpush.js';
import {
  getOpenRouterStatus,
  updateOpenRouterSettings,
  testOpenRouter,
  syncNewsItems,
  listNewsItems,
  listGenerations,
  generateFromNewsItem,
  listSelectableCandidates,
  ensureRssHealthTable,
  summarizeRssHealth,
} from './openrouter.js';
import {
  checkSourceAlive, recordCorrection, listCorrections,
  saveFollows, scoreTopic, topicChange, sanitizeText, safeSlice,
} from './features.js';
import { handleV3, handleAdminV3 } from './v3.js';

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB
const ALLOWED_UPLOAD_TYPES = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif'];

// Canonical public origin (decided 2026-12-12).
const SITE_ORIGIN = 'https://infold.f5.si';
const LEGACY_HOSTS = new Set(['infold.amula.me']); // workers.devは学校等f5.siが開けない環境向けにリダイレクトしない

function xmlEscape(value) {
  return sanitizeText(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// Strip Markdown markers + replacement chars for plain-text feed output.
// Article bodies are stored as Markdown (## headings); feeds must not leak
// the markers, and mojibake (U+FFFD) from older generations is dropped.
function stripMarkdown(value) {
  return sanitizeText(value)
    .replace(/<[^>]*>/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+[.)]\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s*-{3,}\s*$/gm, '');
}

function textExcerpt(value) {
  const flat = stripMarkdown(value).replace(/\s+/g, ' ').trim();
  return safeSlice(flat, 240);
}

// Minimal, safe Markdown -> HTML for JSON Feed content_html.
function markdownToHtml(value) {
  const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const inline = (t) => esc(sanitizeText(t))
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
  return String(value == null ? '' : value)
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => {
      const h = /^#{1,6}\s+(.*)$/.exec(block);
      if (h) return '<h2>' + inline(h[1].trim()) + '</h2>';
      return '<p>' + inline(block.replace(/\n/g, ' ')) + '</p>';
    })
    .join('\n');
}

const ROBOTS_TXT = [
  'User-agent: *',
  'Allow: /',
  'Disallow: /admin',
  'Disallow: /api/',
  `Sitemap: ${SITE_ORIGIN}/sitemap.xml`,
  `Sitemap: ${SITE_ORIGIN}/news-sitemap.xml`,
  '',
].join('\n');

/** One D1 query builds the whole sitemap (home + categories + published posts). */
async function sitemapResponse(env) {
  const res = await env.DB.prepare(
    `SELECT '/' AS path,
            COALESCE((SELECT MAX(COALESCE(updated_at, published_at)) FROM articles
                      WHERE status = 'published'), datetime('now')) AS lastmod,
            -1 AS kind
     UNION ALL
     SELECT '/category/' || c.slug AS path,
            COALESCE((SELECT MAX(COALESCE(a.updated_at, a.published_at)) FROM articles a
                      WHERE a.status = 'published' AND a.category = c.slug),
                     c.created_at) AS lastmod,
            0 AS kind FROM categories c
     UNION ALL
     SELECT '/article/' || id AS path, COALESCE(updated_at, published_at) AS lastmod, 1 AS kind
       FROM articles WHERE status = 'published'
     ORDER BY kind, path`
  ).all();
  const entries = (res.results || []).map((row) => {
    const loc = xmlEscape(SITE_ORIGIN + row.path);
    const lastmodIso = row.lastmod ? normalizeTimestamp(row.lastmod) : null;
    const lastmod = lastmodIso ? `<lastmod>${xmlEscape(lastmodIso)}</lastmod>` : '';
    return `<url><loc>${loc}</loc>${lastmod}</url>`;
  }).join('');
  const body = `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${entries}</urlset>`;
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  });
}

/** Latest published articles as an RSS 2.0 feed. */
async function rssResponse(env, categorySlug, sourceName) {
  let category = null;
  if (categorySlug) {
    category = await env.DB.prepare(
      'SELECT name, name_en, slug FROM categories WHERE slug = ?'
    ).bind(categorySlug).first().catch(() => null);
    if (!category) {
      return new Response('Not found', {
        status: 404,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }
  }
  const res = sourceName
    ? await env.DB.prepare(
        `SELECT id, title, description, content, published_at, updated_at
           FROM articles WHERE status = 'published' AND source_name = ?
          ORDER BY published_at DESC, id DESC LIMIT 50`
      ).bind(sourceName).all()
    : category
    ? await env.DB.prepare(
        `SELECT id, title, description, content, published_at, updated_at
           FROM articles WHERE status = 'published' AND category = ?
          ORDER BY published_at DESC, id DESC LIMIT 20`
      ).bind(category.slug).all()
    : await env.DB.prepare(
        `SELECT id, title, description, content, published_at, updated_at
           FROM articles WHERE status = 'published'
          ORDER BY published_at DESC, id DESC LIMIT 50`
      ).all();
  const items = (res.results || []).map((a) => {
    const link = `${SITE_ORIGIN}/article/${a.id}`;
    const description = textExcerpt(a.description || a.content) || 'INFOLDの記事を読む';
    const pubDate = (parseTimestamp(a.published_at || a.updated_at) || new Date()).toUTCString();
    return `<item>` +
      `<title>${xmlEscape(a.title || '')}</title>` +
      `<link>${xmlEscape(link)}</link>` +
      `<description>${xmlEscape(description)}</description>` +
      `<pubDate>${xmlEscape(pubDate)}</pubDate>` +
      `<guid isPermaLink="true">${xmlEscape(link)}</guid>` +
      `</item>`;
  }).join('');
  const channelTitle = sourceName ? `INFOLD | ${sourceName}` : category ? `INFOLD | ${category.name}` : 'INFOLD';
  const channelLink = category
    ? `${SITE_ORIGIN}/category/${encodeURIComponent(category.slug)}`
    : `${SITE_ORIGIN}/`;
  const selfLink = sourceName
    ? `${SITE_ORIGIN}/rss.xml?source=${encodeURIComponent(sourceName)}`
    : category
    ? `${SITE_ORIGIN}/category/${encodeURIComponent(category.slug)}/rss.xml`
    : `${SITE_ORIGIN}/rss.xml`;
  const channelDesc = category
    ? `INFOLDの${category.name}カテゴリの最新ニュースをお届けするRSSフィードです。`
    : 'IT・AI・テクノロジーの最新ニュースをお届けするINFOLDのRSSフィードです。';
  const body = `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel>` +
    `<title>${xmlEscape(channelTitle)}</title>` +
    `<link>${xmlEscape(channelLink)}</link>` +
    `<atom:link href="${xmlEscape(selfLink)}" rel="self" type="application/rss+xml"/>` +
    `<description>${xmlEscape(channelDesc)}</description>` +
    `<language>ja</language>` +
    items +
    `</channel></rss>`;
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'application/rss+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  });
}

/** Google News sitemap: articles published in the last 2 days only. */
async function newsSitemapResponse(env) {
  const res = await env.DB.prepare(
    `SELECT id, title, published_at FROM articles
      WHERE status = 'published'
        AND published_at IS NOT NULL
        AND datetime(published_at) >= datetime('now', '-2 days')
      ORDER BY published_at DESC, id DESC LIMIT 1000`
  ).all();
  const entries = (res.results || []).map((a) => {
    const loc = xmlEscape(`${SITE_ORIGIN}/article/${a.id}`);
    const date = normalizeTimestamp(a.published_at) || new Date().toISOString();
    return `<url><loc>${loc}</loc><news:news>` +
      `<news:publication><news:name>INFOLD</news:name><news:language>ja</news:language></news:publication>` +
      `<news:publication_date>${xmlEscape(date)}</news:publication_date>` +
      `<news:title>${xmlEscape(a.title || '')}</news:title>` +
      `</news:news></url>`;
  }).join('');
  const body = `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" ` +
    `xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">${entries}</urlset>`;
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=900',
    },
  });
}

function plainText(value) {
  return stripMarkdown(value)
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Latest published articles as a JSON Feed 1.1 document. */
async function jsonFeedResponse(env) {
  const res = await env.DB.prepare(
    `SELECT id, title, description, content, thumbnail, category, published_at, updated_at
       FROM articles WHERE status = 'published'
      ORDER BY published_at DESC, id DESC LIMIT 50`
  ).all();
  const items = (res.results || []).map((a) => {
    const url = `${SITE_ORIGIN}/article/${a.id}`;
    const item = {
      id: url,
      url,
      title: stripMarkdown(a.title || '').trim(),
      summary: textExcerpt(a.description || a.content),
      content_text: plainText(a.content) || textExcerpt(a.description),
      content_html: markdownToHtml(a.content || a.description || ''),
      date_published: normalizeTimestamp(a.published_at || a.updated_at) || new Date().toISOString(),
    };
    const modified = a.updated_at ? normalizeTimestamp(a.updated_at) : null;
    if (modified) item.date_modified = modified;
    if (a.thumbnail && /^https?:\/\//.test(a.thumbnail)) item.image = a.thumbnail;
    if (a.category) item.tags = [a.category];
    return item;
  });
  const feed = {
    version: 'https://jsonfeed.org/version/1.1',
    title: 'INFOLD',
    home_page_url: `${SITE_ORIGIN}/`,
    feed_url: `${SITE_ORIGIN}/feed.json`,
    description: 'IT・AI・テクノロジーの最新ニュースをお届けするINFOLDのJSON Feedです。',
    language: 'ja',
    icon: `${SITE_ORIGIN}/icons/icon-512.png`,
    favicon: `${SITE_ORIGIN}/favicon.svg`,
    items,
  };
  return new Response(JSON.stringify(feed), {
    status: 200,
    headers: {
      'Content-Type': 'application/feed+json; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  });
}

/** llms.txt: site guide for AI search/reference tools.
 *  Mirrors robots.txt policy: reference/search use only, no AI training. */
async function llmsTxtResponse(env) {
  const [cats, latest] = await Promise.all([
    env.DB.prepare('SELECT name, slug FROM categories ORDER BY id').all().catch(() => ({ results: [] })),
    env.DB.prepare(
      `SELECT id, title FROM articles WHERE status = 'published'
        ORDER BY published_at DESC, id DESC LIMIT 20`
    ).all().catch(() => ({ results: [] })),
  ]);
  const lines = [
    '# INFOLD',
    '',
    '> IT・AI・テクノロジーの最新ニュースをお届けする日本のテクノロジーニュースサイト。',
    '',
    '利用条件: 本サイトのコンテンツは検索・参照用途（reference）のみ利用できます。',
    'AIモデルの学習・ファインチューニング（ai-train）への利用は禁止です。',
    'This content may be used for search and reference only. AI training use is not permitted.',
    '',
    '## フィード',
    '',
    `- [RSS](${SITE_ORIGIN}/rss.xml): 最新記事のRSSフィード`,
    `- [JSON Feed](${SITE_ORIGIN}/feed.json): 最新記事のJSON Feed`,
    `- [サイトマップ](${SITE_ORIGIN}/sitemap.xml)`,
    `- [ニュースサイトマップ](${SITE_ORIGIN}/news-sitemap.xml)`,
    '',
    '## カテゴリ',
    '',
  ];
  for (const c of cats.results || []) {
    lines.push(`- [${c.name}](${SITE_ORIGIN}/category/${encodeURIComponent(c.slug)}): ` +
      `RSS ${SITE_ORIGIN}/category/${encodeURIComponent(c.slug)}/rss.xml`);
  }
  lines.push('', '## 最新記事', '');
  for (const a of latest.results || []) {
    lines.push(`- [${stripMarkdown(a.title || '').trim()}](${SITE_ORIGIN}/article/${a.id})`);
  }
  lines.push('');
  return new Response(lines.join('\n'), {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  });
}

/** OpenSearch description: browser address-bar search for /search?q= */
function openSearchResponse() {
  const body = `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/">` +
    `<ShortName>INFOLD</ShortName>` +
    `<Description>INFOLDの記事を検索</Description>` +
    `<InputEncoding>UTF-8</InputEncoding>` +
    `<Image width="192" height="192" type="image/png">${SITE_ORIGIN}/icons/icon-192.png</Image>` +
    `<Url type="text/html" template="${SITE_ORIGIN}/search?q={searchTerms}"/>` +
    `</OpenSearchDescription>`;
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'application/opensearchdescription+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=86400',
    },
  });
}

/** security.txt (RFC 9116): vulnerability report contact.
 *  Contact reuses the already-public address from the tokushoho page. */
function securityTxtResponse() {
  const body = [
    'Contact: mailto:altman@muse.ai',
    'Expires: 2027-12-24T00:00:00.000Z',
    'Preferred-Languages: ja, en',
    `Canonical: ${SITE_ORIGIN}/.well-known/security.txt`,
    '',
  ].join('\n');
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=86400',
    },
  });
}

/** Health check for external monitoring. No personal/admin data. */
async function healthzResponse(env) {
  let dbOk = false;
  let latestArticleAt = null;
  let lastAutoPostAt = null;
  try {
    const row = await env.DB.prepare(
      `SELECT (SELECT MAX(published_at) FROM articles WHERE status = 'published') AS latest,
              (SELECT MAX(updated_at) FROM automation_state WHERE status = 'success') AS auto`
    ).first();
    dbOk = true;
    const iso = normalizeTimestamp;
    latestArticleAt = iso(row && row.latest);
    lastAutoPostAt = iso(row && row.auto);
  } catch (_) { /* dbOk stays false -> 503 */ }
  return new Response(JSON.stringify({
    status: dbOk ? 'ok' : 'degraded',
    db: dbOk,
    latest_article_at: latestArticleAt,
    last_auto_post_at: lastAutoPostAt,
    time: new Date().toISOString(),
  }), {
    status: dbOk ? 200 : 503,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

/** CSP violation report sink (Report-Only observation). Auth-free,
 *  body capped and truncated; stored in an auto-created table
 *  (same pattern as support_clicks), pruned to recent rows. */
async function cspReportResponse(request, env) {
  const MAX = 8192;
  let text = '';
  try {
    const buf = await request.arrayBuffer();
    text = new TextDecoder().decode(buf.slice(0, MAX));
  } catch (_) { /* empty report still acknowledged */ }
  console.log('CSP report:', text.slice(0, 2000));
  if (env.DB && text) {
    try {
      await env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS csp_reports (
           id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL, created_at TEXT NOT NULL
         )`
      ).run();
      await env.DB.prepare(
        'INSERT INTO csp_reports (body, created_at) VALUES (?, ?)'
      ).bind(text, new Date().toISOString()).run();
      await env.DB.prepare(
        `DELETE FROM csp_reports WHERE id NOT IN
           (SELECT id FROM csp_reports ORDER BY id DESC LIMIT 500)`
      ).run();
    } catch (err) {
      console.error('CSP report store failed:', err);
    }
  }
  return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
}

/** Aggregate stored CSP report rows: counts by directive / blocked host
 *  (both sorted by count desc) plus recent samples (host/path only,
 *  query stripped). Zero rows yield empty aggregates, never an error. */
export function aggregateCspRows(rows) {
  const byDirective = {};
  const byHost = {};
  const recent = [];
  let violations = 0;
  for (const row of rows || []) {
    let parsed;
    try { parsed = JSON.parse(row.body); } catch { continue; }
    const items = Array.isArray(parsed) ? parsed : [parsed];
    for (const item of items) {
      const body = (item && (item.body || item['csp-report'])) || {};
      const directive = String(body.effectiveDirective || body['violated-directive'] || 'unknown');
      const blocked = String(body.blockedURL || body['blocked-uri'] || '');
      let host = blocked.slice(0, 60);
      let sample = blocked.slice(0, 120);
      try {
        const u = new URL(blocked);
        host = u.hostname;
        sample = `${u.origin}${u.pathname}`.slice(0, 160);
      } catch { /* inline/eval/data: keep raw prefix */ }
      violations += 1;
      byDirective[directive] = (byDirective[directive] || 0) + 1;
      byHost[host] = (byHost[host] || 0) + 1;
      if (recent.length < 20) recent.push({ directive, blocked: sample, created_at: row.created_at });
    }
  }
  const sortDesc = (obj) => Object.fromEntries(
    Object.entries(obj).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  );
  return {
    violations,
    by_directive: sortDesc(byDirective),
    by_blocked_host: sortDesc(byHost),
    recent,
  };
}

async function loadCspRows(env) {
  try {
    const res = await env.DB.prepare(
      'SELECT body, created_at FROM csp_reports ORDER BY id DESC LIMIT 500'
    ).all();
    return res.results || [];
  } catch { return []; /* table not created yet: zero reports */ }
}

/** Admin-only aggregation of stored CSP reports. */
export async function adminCspReports(env) {
  const rows = await loadCspRows(env);
  return json({
    ok: true,
    report_rows: rows.length,
    last_received_at: rows.length ? rows[0].created_at : null,
    ...aggregateCspRows(rows),
  });
}

/** Key tables/columns each migration creates. Presence is checked
 *  read-only; note some tables are also auto-created at runtime
 *  (rss_source_health, v3 tables), so "applied" means the schema is
 *  present, which is what the running code depends on. */
export const MIGRATION_CHECKS = {
  '0007': {
    tables: { rss_source_health: ['source_name', 'ok', 'item_count', 'duration_ms', 'error', 'checked_at'] },
    indexes: ['idx_rss_source_health_checked'],
  },
  '0008': {
    tables: {
      comments: ['article_id', 'reader_id', 'body', 'status', 'created_at'],
      comment_reports: ['comment_id', 'reader_id', 'reason', 'created_at'],
      reactions: ['article_id', 'kind', 'reader_id', 'anon_key', 'created_at'],
    },
    indexes: ['idx_comments_article_status', 'idx_comment_reports_comment', 'idx_reactions_article_kind'],
  },
};

/** Migration presence per key. Never throws: any missing table,
 *  column, index or DB error reports that migration as not applied. */
export async function migrationStatus(env) {
  const out = {};
  for (const [key, spec] of Object.entries(MIGRATION_CHECKS)) {
    const checks = {};
    try {
      for (const [table, columns] of Object.entries(spec.tables)) {
        const t = await env.DB.prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?"
        ).bind(table).first();
        checks[`table:${table}`] = Boolean(t);
        let present = new Set();
        if (t) {
          const res = await env.DB.prepare(
            'SELECT name FROM pragma_table_info(?)'
          ).bind(table).all();
          present = new Set((res.results || []).map((r) => r.name));
        }
        for (const col of columns) checks[`column:${table}.${col}`] = present.has(col);
      }
      for (const index of spec.indexes) {
        const r = await env.DB.prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?"
        ).bind(index).first();
        checks[`index:${index}`] = Boolean(r);
      }
    } catch { /* fall through: unchecked keys stay absent -> not applied */ }
    out[key] = {
      applied: Object.keys(checks).length > 0 && Object.values(checks).every(Boolean),
      checks,
    };
  }
  return out;
}


/** Admin self-check: read-only aggregates, no personal identifiers.
 *  Each item fails independently so one missing table hides nothing else. */
export async function adminSelfCheck(env) {
  const item = async (fn) => {
    try { return { ok: true, ...(await fn()) }; }
    catch (err) { return { ok: false, error: String((err && err.message) || err).slice(0, 200) }; }
  };
  const count = async (sql) => {
    const r = await env.DB.prepare(sql).first();
    return r ? Number(r.c || 0) : 0;
  };
  // Migration presence first: the rss_health item auto-creates its
  // table, which would mask a not-yet-applied 0007 if checked after.
  const migrations = await item(async () => migrationStatus(env));
  const [csp, corrections, follows, slots, candidates, rssHealth] = await Promise.all([
    item(async () => {
      const agg = aggregateCspRows(await loadCspRows(env));
      return {
        recent_24h: await count("SELECT COUNT(*) AS c FROM csp_reports WHERE datetime(created_at) >= datetime('now','-1 day')"),
        total: await count('SELECT COUNT(*) AS c FROM csp_reports'),
        last_received_at: await (async () => {
          const r = await env.DB.prepare(
            "SELECT strftime('%Y-%m-%dT%H:%M:%fZ', MAX(datetime(created_at))) AS last_at FROM csp_reports"
          ).first();
          return r ? r.last_at : null;
        })(),
        mode: 'report-only',
        violations: agg.violations,
        by_directive: agg.by_directive,
        recent_samples: agg.recent.slice(0, 5),
      };
    }),
    item(async () => ({ total: await count('SELECT COUNT(*) AS c FROM article_corrections') })),
    item(async () => ({
      subscribers: await count("SELECT COUNT(*) AS c FROM push_follows WHERE keywords != '[]' OR categories != '[]'"),
    })),
    item(async () => {
      const res = await env.DB.prepare(
        'SELECT date, status, article_id, error, attempt_count, updated_at FROM automation_state ORDER BY date DESC LIMIT 3'
      ).all();
      // Today's three slots (08:00/12:00/20:00 JST), read-only.
      // Legacy plain-date rows count as the 08:00 slot.
      const now = jstNow();
      const today = jstDateStr(now);
      const nowMin = now.getHours() * 60 + now.getMinutes();
      const slots = [];
      for (const hour of [8, 12, 20]) {
        const key = `${today}#${String(hour).padStart(2, '0')}`;
        let row = await env.DB.prepare(
          'SELECT date, status, article_id, error, attempt_count, updated_at FROM automation_state WHERE date = ?'
        ).bind(key).first();
        if (!row && hour === 8) {
          row = await env.DB.prepare(
            'SELECT date, status, article_id, error, attempt_count, updated_at FROM automation_state WHERE date = ?'
          ).bind(today).first();
        }
        const upcoming = nowMin < hour * 60;
        slots.push({
          slot: `${String(hour).padStart(2, '0')}:00`,
          date: today,
          status: row ? row.status : (upcoming ? 'upcoming' : 'missing'),
          article_id: row ? row.article_id : null,
          error: row ? row.error : null,
          attempt_count: row ? row.attempt_count : null,
          updated_at: row ? row.updated_at : null,
        });
      }
      return { recent: res.results || [], slots };
    }),
    item(async () => {
      // Selectable candidate pool: same pipeline as scheduled selection
      // (newest-48 window, tech-only, near-duplicate exclusion), so the
      // count is what a slot could actually pick from. Read-only.
      const rows = await listSelectableCandidates(env);
      const by_source = { GIGAZINE: 0, GIZMODO: 0, ITFIS: 0, OpenAI: 0, 'Google News': 0, other: 0 };
      for (const row of rows) by_source[candidateSourceBucket(row.source_name, row.source_url)] += 1;
      const sync = await env.DB.prepare(CANDIDATE_LAST_SYNCED_SQL)
        .first().catch(() => null);
      return {
        total: rows.length, selectable: true, by_source,
        last_synced_at: sync ? sync.synced_at : null, low: rows.length < 3,
      };
    }),
    item(async () => {
      await ensureRssHealthTable(env);
      const res = await env.DB.prepare(
        `SELECT source_name, ok, item_count, duration_ms, error, checked_at
         FROM rss_source_health
         WHERE datetime(checked_at) >= datetime('now','-7 days')
         ORDER BY id DESC LIMIT 500`
      ).all();
      return { sources: summarizeRssHealth(res.results || []) };
    }),
  ]);
  return json({ ok: true, checked_at: new Date().toISOString(), csp, corrections, follows, automation: slots, candidates, rss_health: rssHealth, migrations });
}

/** Latest candidate-pool sync time. Rows mix ISO strings
 *  (2026-12-29T01:02:03.000Z, written by the worker) with SQLite
 *  datetime('now') defaults (2026-12-29 01:02:03), and a raw MAX()
 *  string comparison ranks every 'T' form above every space form on
 *  the same day regardless of the actual time. datetime() normalizes
 *  both to UTC before MAX, and strftime returns one ISO form with Z
 *  so the browser does not parse it as local time. */
export const CANDIDATE_LAST_SYNCED_SQL =
  "SELECT strftime('%Y-%m-%dT%H:%M:%fZ', MAX(datetime(COALESCE(updated_at, created_at))))"
  + ' AS synced_at FROM ai_news_items';

/** Bucket a candidate into the five known feeds (+ other). Google News
 *  items carry the publisher name in source_name, so the redirect URL
 *  host is the reliable signal for that bucket. */
export function candidateSourceBucket(name, sourceUrl) {
  let host = '';
  try { host = new URL(String(sourceUrl || '')).hostname.toLowerCase(); } catch (_) { host = ''; }
  if (host === 'news.google.com') return 'Google News';
  const n = String(name || '').trim().toLowerCase();
  if (n.includes('gigazine')) return 'GIGAZINE';
  if (n.includes('gizmodo')) return 'GIZMODO';
  if (n.includes('itfis')) return 'ITFIS';
  if (n.includes('openai')) return 'OpenAI';
  if (n.includes('google news') || n.includes('googleニュース')) return 'Google News';
  return 'other';
}

/** Settings keys allowed in a backup export (allowlist, not denylist:
 *  a future access_key / signing_key style secret must not leak just
 *  because its name was not anticipated). */
export const BACKUP_SETTING_KEYS = new Set([
  'automation_enabled',
  'openrouter_enabled', 'openrouter_auto_generate', 'openrouter_auto_publish',
  'openrouter_daily_limit', 'openrouter_model',
]);
export function isExportableSettingKey(key) {
  return BACKUP_SETTING_KEYS.has(String(key || ''));
}

/** Split ids for IN (...) queries, staying under D1 bind limits. */
export function chunkArray(arr, size = 50) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

/**
 * Admin D1 backup export (read-only).
 * Articles are capped per response (default 1000, max 2000) because a
 * single JSON body must stay bounded; use ?limit=&offset= to page through
 * the rest (response carries total_articles / next_offset). Corrections
 * are attached per article. Secrets, reader credentials, push endpoints
 * and point balances are never included.
 */
export async function adminBackup(env, url) {
  const limit = clampInt(Number(url.searchParams.get('limit')), 1, 2000, 1000);
  const offset = clampInt(Number(url.searchParams.get('offset')), 0, 1000000, 0);
  try {
    const totalRow = await env.DB.prepare('SELECT COUNT(*) AS c FROM articles').first();
    const total = totalRow ? Number(totalRow.c || 0) : 0;
    const arts = await env.DB.prepare(
      `SELECT id, title, description, content, thumbnail, category, status, featured,
              source_url, source_name, published_at, created_at, updated_at, is_automated
       FROM articles ORDER BY id ASC LIMIT ? OFFSET ?`
    ).bind(limit, offset).all();
    const articles = arts.results || [];
    // Corrections in chunks: binding every article id at once exceeds
    // the D1 parameter limit once a page holds 100+ articles.
    const corrections = [];
    const ids = articles.map((a) => Number(a.id)).filter(Boolean);
    for (const chunk of chunkArray(ids, 50)) {
      const res = await env.DB.prepare(
        `SELECT id, article_id, note, created_at FROM article_corrections
         WHERE article_id IN (${chunk.map(() => '?').join(',')}) ORDER BY article_id, id`
      ).bind(...chunk).all();
      corrections.push(...(res.results || []));
    }
    const byArticle = new Map();
    for (const c of corrections) {
      if (!byArticle.has(c.article_id)) byArticle.set(c.article_id, []);
      byArticle.get(c.article_id).push({ id: c.id, note: c.note, created_at: c.created_at });
    }
    for (const a of articles) a.corrections = byArticle.get(a.id) || [];
    // No silent empty fallbacks: a partial backup that looks complete
    // is worse than an explicit failure.
    const cats = await env.DB.prepare(
      'SELECT id, name, name_en, slug, sort_order, created_at FROM categories ORDER BY sort_order, id'
    ).all();
    const setRows = await env.DB.prepare('SELECT key, value, updated_at FROM settings ORDER BY key').all();
    const settings = {};
    for (const row of setRows.results || []) {
      if (isExportableSettingKey(row.key)) settings[row.key] = row.value;
    }
    const body = JSON.stringify({
      ok: true,
      type: 'infold-backup',
      version: 1,
      exported_at: new Date().toISOString(),
      total_articles: total,
      limit, offset,
      next_offset: offset + articles.length < total ? offset + articles.length : null,
      articles,
      categories: cats.results || [],
      settings,
    }, null, 2);
    const stamp = new Date().toISOString().slice(0, 10);
    return new Response(body, {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="infold-backup-${stamp}.json"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    // Keep the DB error in the server log only; the response stays a
    // generic failure even though this endpoint is admin-only.
    console.error('adminBackup failed:', err);
    return json({ ok: false, error: 'backup_failed' }, 500);
  }
}

const SECURITY_HEADERS = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'SAMEORIGIN',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

// CSP is Report-Only for now: observe violations (Meax ads, inline
// script/style, arbitrary article thumbnail hosts) without breaking
// display/ads/notifications. Aggregated reports: GET /api/admin/csp-reports.
// 2026-12-25 aggregation (7 rows / 13 violations): connect-src api.meax.jp x8
// (Meax ad API), script-src-elem static.cloudflareinsights.com x4 (Cloudflare
// Web Analytics beacon), script-src example.invalid x1 (test). The two real
// hosts are now allowlisted below; still Report-Only, not enforced.
// 2026-12-27 enforce judgement: the admin aggregation could not be
// confirmed from an unauthenticated check (401), so unknown violations
// after 2026-12-25 cannot be excluded. Keep Report-Only with reporting
// until the aggregate shows zero / known-host-only violations.
const CSP_REPORT_ONLY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://ar-cdn.net https://maa-sdk.dstk.jp https://static.cloudflareinsights.com https://challenges.cloudflare.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self' https://ar-cdn.net https://*.dstk.jp https://api.meax.jp",
  "frame-src https:",
  "media-src 'self' data: blob: https:",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "frame-ancestors 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  'report-uri /csp-report',
  'report-to csp-endpoint',
].join('; ');

function withSecurityHeaders(resp) {
  const headers = new Headers(resp.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(k)) headers.set(k, v);
  }
  if ((headers.get('content-type') || '').includes('text/html')) {
    if (!headers.has('Content-Security-Policy-Report-Only')) {
      headers.set('Content-Security-Policy-Report-Only', CSP_REPORT_ONLY);
    }
    if (!headers.has('Reporting-Endpoints')) {
      headers.set('Reporting-Endpoints', 'csp-endpoint="/csp-report"');
    }
  }
  return new Response(resp.body, {
    status: resp.status,
    statusText: resp.statusText,
    headers,
  });
}

function base64Bytes(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export default {
  async fetch(request, env, ctx) {
    return withSecurityHeaders(await handleFetch(request, env, ctx));
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      handleScheduled(env).catch((err) => {
        console.error('Scheduled automation error:', err);
      })
    );
    // 新着記事の FCM プッシュ通知（未設定時は何もしない）
    ctx.waitUntil(
      handlePushNotifications(env).catch((err) => {
        console.error('Scheduled push error:', err);
      })
    );
    // 新着記事の Web Push 通知（VAPID 未設定時は何もしない）
    ctx.waitUntil(
      handleWebPushNotifications(env).catch((err) => {
        console.error('Scheduled web push error:', err);
      })
    );
  },
};

const KNOWN_PAGE_ROUTES = new Set([
  '/', '/articles', '/itfis', '/search', '/bookmarks', '/notifications',
  '/foryou', '/queue', '/digest', '/weekly', '/sources', '/stats',
  '/account', '/points', '/tokushoho',
  '/admin', '/admin/login', '/admin/articles', '/admin/articles/new',
  '/admin/categories', '/admin/ai', '/admin/settings',
]);

function isKnownPageRoute(path) {
  if (KNOWN_PAGE_ROUTES.has(path)) return true;
  if (/^\/article\/\d+$/.test(path)) return true;
  if (/^\/category\/[^/]+$/.test(path)) return true;
  if (/^\/admin\/articles\/\d+\/edit$/.test(path)) return true;
  return false;
}

/** Known route shape + (for article/category) the row actually exists.
 *  DB errors fail open so an outage never 404s the whole site. */
async function pageRouteExists(env, path) {
  if (!isKnownPageRoute(path)) return false;
  const articleMatch = /^\/article\/(\d+)$/.exec(path);
  if (articleMatch && env.DB) {
    const row = await env.DB.prepare(
      "SELECT id FROM articles WHERE id = ? AND status = 'published'"
    ).bind(Number(articleMatch[1])).first().catch(() => 'error');
    return row !== null;
  }
  const categoryMatch = /^\/category\/([^/]+)$/.exec(path);
  if (categoryMatch && env.DB) {
    let slug = categoryMatch[1];
    try { slug = decodeURIComponent(slug); } catch (_) { /* keep raw */ }
    const row = await env.DB.prepare(
      'SELECT slug FROM categories WHERE slug = ?'
    ).bind(slug).first().catch(() => 'error');
    return row !== null;
  }
  return true;
}


// ============================================================
// Maintenance mode (INFOLD 3.0 年明けアップデート準備)
// 切替は wrangler.jsonc の vars.MAINTENANCE_MODE 1か所のみ。
// "true" の間、読者向けページと公開APIは 503 の修理中表示を返し、
// /admin・/api/admin/*・/healthz・Stripe webhook・cron(自動投稿/Push)は
// 従来どおり動く。戻すときは "false" にして再deployするだけ。
// ============================================================
function maintenanceHtml() {
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>修理中 | INFOLD</title>
<link rel="icon" href="/favicon.ico">
<style>
  :root{color-scheme:dark light;--bg:#101114;--fg:#f2f3f4;--mut:#a7adb5;--card:#17191d;--line:#2a2d33;--green:#83C441}
  @media (prefers-color-scheme:light){:root{--bg:#ffffff;--fg:#14161a;--mut:#5b6169;--card:#ffffff;--line:#d8dbdf;--green:#6EAA35}}
  *{box-sizing:border-box}
  body{margin:0;min-height:100svh;display:grid;place-items:center;background:var(--bg);color:var(--fg);
    font-family:"Hiragino Kaku Gothic ProN","Yu Gothic UI","Noto Sans JP",system-ui,sans-serif;padding:24px}
  main{max-width:560px;width:100%;text-align:center;border:1px solid var(--line);border-radius:16px;
    background:var(--card);padding:48px 32px}
  .logo{width:64px;height:64px;margin:0 auto 20px;border-radius:14px;background:#83C441;color:#101114;
    display:grid;place-items:center;font-size:38px;font-weight:800;line-height:1}
  .gear{color:var(--green);margin-bottom:8px}
  h1{font-size:32px;margin:8px 0 12px;letter-spacing:.02em}
  p{color:var(--mut);line-height:1.9;margin:0}
  .next{margin-top:20px;padding-top:20px;border-top:1px solid var(--line);color:var(--fg);font-weight:700}
  .next span{color:var(--green)}
</style>
</head>
<body>
<main>
  <div class="logo" aria-hidden="true">N</div>
  <div class="gear" aria-hidden="true">
    <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 9 19.4a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.51 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9c.24.6.86 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1z"/></svg>
  </div>
  <h1>修理中</h1>
  <p>INFOLDは現在、修理・アップデート作業中です。<br>ご不便をおかけしますが、しばらくお待ちください。</p>
  <p class="next">年明けに <span>INFOLD 3.0</span> 大幅アップデート予定</p>
</main>
</body>
</html>`;
}

function maintenanceResponse(request, path) {
  const headers = { 'Cache-Control': 'no-store', 'Retry-After': '3600' };
  if (path.startsWith('/api')) {
    return new Response(JSON.stringify({ error: 'maintenance', message: 'INFOLD is under maintenance.' }), {
      status: 503,
      headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' },
    });
  }
  return new Response(request.method === 'HEAD' ? null : maintenanceHtml(), {
    status: 503,
    headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' },
  });
}

/** Paths that stay available while MAINTENANCE_MODE is on. */
function maintenanceExempt(path, method) {
  if (path === '/healthz' || path === '/robots.txt') return true;
  if (path === '/.well-known/security.txt' || path === '/.well-known/assetlinks.json') return true;
  if (path === '/sw.js' || path === '/manifest.json') return true;
  if (path === '/favicon.ico' || path === '/ogp.png' || ICON_PNG_B64[path]) return true;
  if (/^\/og\/[a-z]+\.png$/.test(path)) return true;
  if (path === '/admin' || path.startsWith('/admin/')) return true;
  if (path === '/api/admin' || path.startsWith('/api/admin/')) return true;
  if (method === 'POST' && path === '/api/billing/webhook') return true;
  if (method === 'POST' && path === '/csp-report') return true;
  return false;
}

async function handleFetch(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  // Canonical host + HTTPS. Applied before everything else (including
  // /api/) so old domains and plain HTTP never reach the app. The frontend
  // calls APIs with relative paths, and no client in this repo targets the
  // legacy hosts directly.
  if (LEGACY_HOSTS.has(url.hostname.toLowerCase()) || url.protocol === 'http:') {
    const target = new URL(url.toString());
    target.protocol = 'https:';
    target.host = 'infold.f5.si';
    return Response.redirect(target.toString(), 301);
  }

  const readOnly = method === 'GET' || method === 'HEAD';
  const stripBody = (resp) => method === 'HEAD'
    ? new Response(null, { status: resp.status, headers: resp.headers })
    : resp;

  try {
    // ---- maintenance mode (see MAINTENANCE_MODE in wrangler.jsonc) ----
    if (env.MAINTENANCE_MODE === 'true' && !maintenanceExempt(path, method)) {
      return maintenanceResponse(request, path);
    }

    // ---- brand images (Worker-served; see brand-images.js) ----
    if (readOnly && (path === '/ogp.png' || path === '/favicon.ico')) {
      const isOgp = path === '/ogp.png';
      return stripBody(new Response(base64Bytes(isOgp ? OGP_PNG_B64 : FAVICON_ICO_B64), {
        headers: {
          'Content-Type': isOgp ? 'image/png' : 'image/x-icon',
          'Cache-Control': 'public, max-age=86400',
        },
      }));
    }

    // PNG icons: Worker-served brand-green versions override the stale
    // repo binaries under html/icons/ (see brand-images.js).
    if (readOnly && ICON_PNG_B64[path]) {
      return stripBody(new Response(base64Bytes(ICON_PNG_B64[path]), {
        headers: {
          'Content-Type': 'image/png',
          'Cache-Control': 'public, max-age=86400',
        },
      }));
    }

    // ---- category OG images ----
    const ogMatch = /^\/og\/([a-z]+)\.png$/.exec(path);
    if (readOnly && ogMatch && OG_IMAGES[ogMatch[1]]) {
      return stripBody(new Response(base64Bytes(OG_IMAGES[ogMatch[1]]), {
        headers: {
          'Content-Type': 'image/png',
          'Cache-Control': 'public, max-age=31536000, immutable',
        },
      }));
    }

    // ---- API ----
    if (path.startsWith('/api')) {
      if (method === 'GET' && path.startsWith('/api/images/')) {
        return serveImage(request, env, path.slice('/api/images/'.length));
      }
      if (method === 'GET' && path === '/api/articles') return listArticles(env, url);
      if (method === 'GET' && /^\/api\/articles\/\d+$/.test(path)) return getArticle(env, path);
      if (method === 'GET' && path === '/api/categories') return listCategories(env);
      if (method === 'GET' && path === '/api/search') return searchArticles(env, url);
      if (method === 'GET' && path === '/api/ogp') return fetchOgpPreview(url);
      if (method === 'POST' && path === '/api/translate') return translateArticle(request, env);
      // ---- Stripe webhook (signature-verified, no session/CSRF) ----
      if (method === 'POST' && path === '/api/billing/webhook') {
        return handleStripeWebhook(request, env);
      }
      if (method === 'POST' && /^\/api\/articles\/\d+\/view$/.test(path)) {
        if (!csrfOk(request, env, url)) return json({ error: 'csrf_rejected' }, 403);
        return recordArticleView(request, env, Number(path.split('/')[3]));
      }
      if (method === 'POST' && path === '/api/support/click') {
        const body = await readBodyJson(request).catch(() => null);
        const place = ['footer', 'article', 'banner'].includes(body?.place) ? body.place : null;
        if (place) {
          await env.DB.prepare(
            `CREATE TABLE IF NOT EXISTS support_clicks (
               place TEXT PRIMARY KEY, count INTEGER NOT NULL DEFAULT 0, updated_at TEXT
             )`
          ).run().catch(() => {});
          await env.DB.prepare(
            `INSERT INTO support_clicks (place, count, updated_at) VALUES (?, 1, ?)
             ON CONFLICT(place) DO UPDATE SET count = count + 1, updated_at = excluded.updated_at`
          ).bind(place, new Date().toISOString()).run().catch(() => {});
        }
        return json({ ok: true });
      }
      // ---- reader auth & points (points feature) ----
      if (
        path === '/api/auth/register' || path === '/api/auth/login' || path === '/api/auth/logout' ||
        path === '/api/auth/password-reset/request' || path === '/api/auth/password-reset/confirm' ||
        path === '/api/auth/me' || path === '/api/points' || path === '/api/points/history' ||
        path === '/api/points/ad-free' || path === '/api/points/redeem' || path === '/api/billing/checkout' ||
        /^\/api\/articles\/\d+\/complete$/.test(path)
      ) {
        return handleReader(request, env, url, path, method);
      }
      // ---- push notification device tokens (Android app) ----
      if (method === 'POST' && (path === '/api/push/register' || path === '/api/push/unregister')) {
        if (!csrfOk(request, env, url)) return json({ error: 'csrf_rejected' }, 403);
        return path === '/api/push/register'
          ? registerPushDevice(request, env)
          : unregisterPushDevice(request, env);
      }
      // ---- Web Push subscriptions (browser / iOS home-screen PWA) ----
      if (method === 'GET' && path === '/api/push/public-key') return getWebPushPublicKey(env);
      if (method === 'POST' && path === '/api/push/follows') {
        if (!csrfOk(request, env, url)) return json({ error: 'csrf_rejected' }, 403);
        const body = await readBodyJson(request);
        const endpoint = String(body?.endpoint || '').trim();
        if (!endpoint || endpoint.length > 2048) return json({ error: 'invalid_endpoint' }, 400);
        const follows = await saveFollows(env, 'web', endpoint, body);
        return json({ ok: true, follows });
      }
      if (method === 'POST' && (path === '/api/push/subscribe' || path === '/api/push/unsubscribe')) {
        if (!csrfOk(request, env, url)) return json({ error: 'csrf_rejected' }, 403);
        return path === '/api/push/subscribe'
          ? registerWebPushSubscription(request, env)
          : unregisterWebPushSubscription(request, env);
      }
      if (path.startsWith('/api/v3/')) {
        if (method !== 'GET' && method !== 'HEAD' && !csrfOk(request, env, url)) {
          return json({ error: 'csrf_rejected' }, 403);
        }
        const v3 = await handleV3(request, env, url, path, method);
        if (v3) return v3;
        return json({ error: 'not_found' }, 404);
      }
      if (path.startsWith('/api/admin')) return handleAdmin(request, env, url, path, method);
      return json({ error: 'not_found' }, 404);
    }

    // ---- PWA files (manifest / service worker / digital asset links) ----
    // ・sw.js / manifest.json: 更新を確実に反映させるためキャッシュさせない
    // ・.well-known/assetlinks.json: TWA 検証用。存在しない場合は SPA
    //   フォールバック（index.html）を返さず 404 にする
    if (
      readOnly &&
      (path === '/sw.js' || path === '/manifest.json' || path === '/.well-known/assetlinks.json')
    ) {
      const pwaResp = await env.ASSETS.fetch(request);
      const pwaHeaders = new Headers(pwaResp.headers);
      pwaHeaders.set('Cache-Control', 'no-cache, must-revalidate');
      if (path === '/.well-known/assetlinks.json') {
        pwaHeaders.set('Content-Type', 'application/json');
      }
      return stripBody(new Response(pwaResp.body, { status: pwaResp.status, headers: pwaHeaders }));
    }

    // ---- SEO / feed endpoints (must run before the SPA fallback) ----
    // HEAD is treated like GET so monitoring/curl -I sees the real headers.
    const seoRead = method === 'GET' || method === 'HEAD';
    const headSafe = (resp) => method === 'HEAD'
      ? new Response(null, { status: resp.status, headers: resp.headers })
      : resp;
    if (seoRead && path === '/robots.txt') {
      return headSafe(new Response(ROBOTS_TXT, {
        status: 200,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'public, max-age=3600',
        },
      }));
    }
    if (seoRead && path === '/sitemap.xml') return headSafe(await sitemapResponse(env));
    if (seoRead && path === '/news-sitemap.xml') return headSafe(await newsSitemapResponse(env));
    if (seoRead && path === '/feed.json') return headSafe(await jsonFeedResponse(env));
    if (seoRead && path === '/llms.txt') return headSafe(await llmsTxtResponse(env));
    if (seoRead && path === '/opensearch.xml') return headSafe(openSearchResponse());
    if (seoRead && path === '/healthz') return headSafe(await healthzResponse(env));
    if (seoRead && path === '/.well-known/security.txt') return headSafe(securityTxtResponse());
    if (method === 'POST' && path === '/csp-report') return cspReportResponse(request, env);
    if (seoRead && path === '/feed') {
      return headSafe(Response.redirect(`${SITE_ORIGIN}/rss.xml`, 301));
    }
    if (seoRead && path === '/rss.xml') return headSafe(await rssResponse(env, null, (url.searchParams.get('source') || '').slice(0, 120) || null));
    const catRssMatch = /^\/category\/([^/]+)\/rss\.xml$/.exec(path);
    if (seoRead && catRssMatch) {
      let slug = catRssMatch[1];
      try { slug = decodeURIComponent(slug); } catch (_) { /* keep raw */ }
      return headSafe(await rssResponse(env, slug));
    }

    // ---- Static assets (SPA) ----
    if (readOnly && env.ASSETS) {
      // ASSETS only answers GET; ask it as GET and strip the body for HEAD.
      const assetReq = method === 'HEAD'
        ? new Request(url.toString(), { method: 'GET', headers: request.headers })
        : request;
      const assetResp = await env.ASSETS.fetch(assetReq);
      if (assetResp.status === 200) {
        // index.html contains the whole UI/CSS — never let browsers or the
        // edge cache serve a stale copy, or phones show an outdated design.
        if ((assetResp.headers.get('content-type') || '').includes('text/html')) {
          return stripBody(await htmlResponse(assetResp, env, url, path));
        }
        return stripBody(assetResp);
      }
      // File-like paths (with an extension) that don't exist are real 404s,
      // not SPA routes — don't answer them with 200 + index.html.
      if (/\.[a-zA-Z0-9]{1,10}$/.test(path)) {
        return stripBody(new Response('Not found', {
          status: 404,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        }));
      }
      // Trailing slash on a known page route -> canonical without slash.
      if (path.length > 1 && path.endsWith('/') && isKnownPageRoute(path.slice(0, -1))) {
        const target = new URL(url.toString());
        target.pathname = path.slice(0, -1);
        return stripBody(Response.redirect(target.toString(), 301));
      }
      // SPA fallback only for known front-end routes. Unknown page URLs,
      // missing articles and unknown categories are real 404s (the SPA
      // still renders its JP/EN not-found screen, with a 404 status).
      // Note: fetch '/' (not '/index.html') because Cloudflare redirects
      // /index.html -> / with 307, which would defeat the SPA fallback.
      const indexUrl = new URL('/', url);
      const fallback = await env.ASSETS.fetch(new Request(indexUrl.toString(), assetReq));
      if (!(await pageRouteExists(env, path))) {
        return stripBody(await htmlResponse(fallback, env, url, path, 404));
      }
      return stripBody(await htmlResponse(fallback, env, url, path));
    }
    return new Response('Not found', { status: 404 });
  } catch (err) {
    console.error('Unhandled error:', err);
    return json({ error: 'server_error', message: String((err && err.message) || err) }, 500);
  }
}

// ============================================================
// Admin API
// ============================================================

async function handleAdmin(request, env, url, path, method) {
  // login / logout do not require an existing session
  if (method === 'POST' && path === '/api/admin/login') return login(request, env);
  if (method === 'POST' && path === '/api/admin/logout') return logout(request, env);

  const { user, response } = await requireAdmin(env, request);
  if (response) return response;

  // CSRF defense: same-origin (or configured Pages origin) + custom header for mutations
  if (method === 'POST' || method === 'PUT' || method === 'DELETE') {
    if (request.headers.get('X-Requested-With') !== 'XMLHttpRequest') {
      return json({ error: 'csrf_rejected' }, 403);
    }
    const origin = request.headers.get('Origin');
    if (origin) {
      try {
        // When the frontend is hosted on Cloudflare Pages and proxies /api/* to
        // this Worker, the Origin is the Pages host, not this Worker's host.
        // Allow it via the ALLOWED_ORIGINS var (comma-separated host list).
        const allowed = (env.ALLOWED_ORIGINS || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const host = new URL(origin).host;
        if (host !== url.host && !allowed.includes(host)) {
          return json({ error: 'csrf_rejected' }, 403);
        }
      } catch {
        return json({ error: 'csrf_rejected' }, 403);
      }
    }
  }

  // ---- auth state ----
  if (method === 'GET' && path === '/api/admin/me') return json({ user });

  // ---- INFOLD 3.0 admin (analytics / comments) ----
  if (path.startsWith('/api/admin/v3/') || path.startsWith('/api/admin/comments')) {
    const v3 = await handleAdminV3(request, env, url, path, method);
    if (v3) return v3;
    return json({ error: 'not_found' }, 404);
  }

  // ---- reader password reset (admin only; auth+CSRF above) ----
  if (method === 'POST' && path === '/api/admin/readers/reset-password') return resetReaderPassword(env, request);

  // ---- stats / dashboard ----
  if (method === 'GET' && path === '/api/admin/stats') return adminStats(env);
  if (method === 'GET' && path === '/api/admin/csp-reports') return adminCspReports(env);
  if (method === 'GET' && path === '/api/admin/self-check') return adminSelfCheck(env);
  if (method === 'GET' && path === '/api/admin/backup') {
    // Same CSRF bar as mutations: a top-level navigation (SameSite=Lax
    // cookie attached) must not be able to force a backup download.
    if (request.headers.get('X-Requested-With') !== 'XMLHttpRequest') {
      return json({ error: 'csrf_rejected' }, 403);
    }
    return adminBackup(env, url);
  }
  if (method === 'GET' && path === '/api/admin/codes') return json({ codes: await listRedeemCodes(env) });
  if (method === 'POST' && path === '/api/admin/codes') {
    const body = await readBodyJson(request);
    const count = clampInt(body?.count, 1, 50, 3);
    const days = clampInt(body?.days, 1, 365, 7);
    return json({ codes: await createRedeemCodes(env, count, days) });
  }
  if (method === 'POST' && path === '/api/admin/push/broadcast') {
    const body = await readBodyJson(request);
    const title = String(body?.title || 'INFOLD').trim().slice(0, 100) || 'INFOLD';
    const text = String(body?.body || '').trim().slice(0, 200);
    const url = String(body?.url || '').trim().slice(0, 500);
    if (!text) return json({ ok: false, error: 'body_required' }, 400);
    const result = await broadcastWebPush(env, { title, body: text, url });
    return json(result, result.ok ? 200 : 502);
  }
  if (method === 'POST' && path === '/api/admin/push/test') {
    const body = await readBodyJson(request);
    const endpoint = String(body?.endpoint || '').trim();
    if (!endpoint) return json({ ok: false, error: 'endpoint_required' }, 400);
    const result = await sendTestWebPush(env, endpoint);
    return json(result, result.ok ? 200 : 502);
  }

  // ---- articles ----
  if (method === 'GET' && path === '/api/admin/articles') return adminListArticles(env, url);
  if (method === 'GET' && /^\/api\/admin\/articles\/\d+$/.test(path)) return adminGetArticle(env, path);
  if (method === 'POST' && path === '/api/admin/articles') return adminCreateArticle(env, request);
  if (method === 'PUT' && /^\/api\/admin\/articles\/\d+$/.test(path)) return adminUpdateArticle(env, request, path);
  if (method === 'DELETE' && /^\/api\/admin\/articles\/\d+$/.test(path)) return adminDeleteArticle(env, path);

  // ---- R2 upload ----
  if (method === 'POST' && path === '/api/admin/upload') return adminUpload(env, request);

  // ---- automation ----
  if (method === 'GET' && path === '/api/admin/automation') return json(await getAutomationStatus(env));
  if (method === 'POST' && path === '/api/admin/automation/toggle') {
    const body = await readBodyJson(request);
    const enabled = !!body?.enabled;
    await setAutomationEnabled(env, enabled);
    return json({ ok: true, enabled });
  }
  if (method === 'POST' && path === '/api/admin/automation/run') {
    const result = await runAutomationNow(env);
    if (result.ok) return json({ ok: true, articleId: result.articleId });
    return json({ ok: false, code: result.code, error: result.error }, 409);
  }

  // ---- OpenRouter AI article generation ----
  if (method === 'GET' && path === '/api/admin/ai/status') return json(await getOpenRouterStatus(env));
  if (method === 'POST' && path === '/api/admin/ai/settings') {
    try {
      return json(await updateOpenRouterSettings(env, await readBodyJson(request)));
    } catch (err) {
      return json({ error: err.code || 'invalid_request', message: err.message }, err.status || 400);
    }
  }
  if (method === 'POST' && path === '/api/admin/ai/test') {
    const body = await readBodyJson(request);
    return json(await testOpenRouter(env, body?.model, body?.apiKey));
  }
  if (method === 'GET' && path === '/api/admin/ai/news') {
    if (url.searchParams.get('refresh') === '1') {
      try { await syncNewsItems(env); } catch (err) {
        return json({ error: 'sync_failed', message: String((err && err.message) || err).slice(0, 300) }, 502);
      }
    }
    return json({ items: await listNewsItems(env, 50) });
  }
  if (method === 'GET' && path === '/api/admin/ai/generations') {
    return json({ generations: await listGenerations(env, 50) });
  }
  if (method === 'POST' && path === '/api/admin/ai/generate') {
    const body = await readBodyJson(request);
    const newsItemId = clampInt(body?.newsItemId, 1, 1e12, 0);
    if (!newsItemId) return json({ error: 'news_item_required' }, 400);
    try {
      const result = await generateFromNewsItem(env, newsItemId, {
        force: !!body?.force,
        autoPublish: !!body?.autoPublish,
      });
      return json(result, result.duplicate ? 200 : 201);
    } catch (err) {
      return json({
        error: err.code || 'generation_failed',
        message: err.message || 'AI generation failed',
        reasonCode: err.reasonCode || null,
        retryAfter: err.retryAfter || null,
      }, err.status || 502);
    }
  }

  // ---- categories ----
  if (method === 'POST' && path === '/api/admin/categories') return adminCreateCategory(env, request);
  if (method === 'PUT' && /^\/api\/admin\/categories\/\d+$/.test(path)) return adminUpdateCategory(env, request, path);
  if (method === 'DELETE' && /^\/api\/admin\/categories\/\d+$/.test(path)) return adminDeleteCategory(env, path);

  return json({ error: 'not_found' }, 404);
}

async function login(request, env) {
  const body = await readBodyJson(request);
  const email = String(body?.email || '').trim().toLowerCase();
  const password = String(body?.password || '');
  if (!email || !password) return json({ error: 'invalid_request' }, 400);

  const user = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
  if (!user) return json({ error: 'invalid_credentials' }, 401);
  const valid = await verifyPassword(password, user.password_hash);
  if (!valid) return json({ error: 'invalid_credentials' }, 401);

  const token = await createSession(env, user.id);
  return json(
    { ok: true, user: { id: user.id, email: user.email, name: user.name, role: user.role } },
    200,
    { 'Set-Cookie': cookieHeader(token, isSecureRequest(request)) }
  );
}

async function logout(request, env) {
  const token = readCookie(request, COOKIE_NAME);
  await deleteSession(env, token);
  return json({ ok: true }, 200, { 'Set-Cookie': clearCookieHeader() });
}

// ============================================================
// Reader auth & points API (points feature)
// ============================================================

/** Same CSRF rules as the admin APIs: custom header + same-origin check. */
function csrfOk(request, env, url) {
  if (request.headers.get('X-Requested-With') !== 'XMLHttpRequest') return false;
  const origin = request.headers.get('Origin');
  if (origin) {
    try {
      const allowed = (env.ALLOWED_ORIGINS || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const host = new URL(origin).host;
      if (host !== url.host && !allowed.includes(host)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

async function handleReader(request, env, url, path, method) {
  if (method === 'POST' && !csrfOk(request, env, url)) {
    return json({ error: 'csrf_rejected' }, 403);
  }

  // ---- auth ----
  if (method === 'POST' && path === '/api/auth/register') return registerReader(env, request);
  if (method === 'POST' && path === '/api/auth/login') return loginReader(env, request);
  if (method === 'POST' && path === '/api/auth/logout') return logoutReader(env, request);
  if (method === 'POST' && path === '/api/auth/password-reset/request') return requestPasswordReset(env, request);
  if (method === 'POST' && path === '/api/auth/password-reset/confirm') return confirmPasswordReset(env, request);
  if (method === 'GET' && path === '/api/auth/me') return meReader(env, request);

  // ---- points (reader login required) ----
  if (method === 'POST' && /^\/api\/articles\/\d+\/complete$/.test(path)) {
    const { reader, response } = await requireReader(env, request);
    if (response) return response;
    const articleId = Number(path.split('/')[3]);
    const res = await awardArticlePoints(env, reader, articleId);
    if (res.error === 'not_found') return json({ error: 'not_found' }, 404);
    return json(res);
  }
  if (method === 'GET' && path === '/api/points') {
    const { reader, response } = await requireReader(env, request);
    if (response) return response;
    return json(await getPointsSummary(env, reader));
  }
  if (method === 'GET' && path === '/api/points/history') {
    const { reader, response } = await requireReader(env, request);
    if (response) return response;
    const limit = clampInt(url.searchParams.get('limit'), 1, 100, 50);
    return json({ history: await getPointHistory(env, reader.id, limit) });
  }
  if (method === 'POST' && path === '/api/points/ad-free') {
    const { reader, response } = await requireReader(env, request);
    if (response) return response;
    const body = await readBodyJson(request);
    const plan = clampInt(body?.plan, 0, 100000, 0);
    const res = await spendPointsForAdFree(env, reader, plan);
    if (res.error === 'invalid_plan') return json({ error: 'invalid_plan' }, 400);
    if (res.error === 'insufficient_points') return json({ error: 'insufficient_points', points: res.points }, 409);
    return json(res);
  }
  if (method === 'GET' && path === '/api/points/ad-free') {
    const { reader, response } = await requireReader(env, request);
    if (response) return response;
    return json(await getAdFreeStatus(env, reader.id));
  }
  if (method === 'POST' && path === '/api/points/redeem') {
    const { reader, response } = await requireReader(env, request);
    if (response) return response;
    const body = await readBodyJson(request);
    const res = await redeemCode(env, reader, body?.code);
    if (res.error) return json({ error: res.error }, 400);
    return json(res);
  }
  if (method === 'POST' && path === '/api/billing/checkout') {
    const { reader, response } = await requireReader(env, request);
    if (response) return response;
    const body = await readBodyJson(request);
    const res = await createPointCheckout(env, reader, String(body?.pack || ''), url.origin);
    if (res.error) return json({ error: res.error }, res.status || 400);
    return json({ url: res.url });
  }
  return json({ error: 'not_found' }, 404);
}

// ============================================================
// Public API
// ============================================================

async function listArticles(env, url) {
  const page = clampInt(url.searchParams.get('page'), 1, 1000, 1);
  const limit = clampInt(url.searchParams.get('limit'), 1, 50, 12);
  const category = url.searchParams.get('category');
  const source = url.searchParams.get('source');
  const featured = url.searchParams.get('featured') === '1' ? 1 : null;
  const exclude = url.searchParams.get('exclude');

  const where = ["status = 'published'"];
  const params = [];
  if (category) {
    where.push('category = ?');
    params.push(category);
  }
  if (source) {
    where.push('source_name = ?');
    params.push(source);
  }
  if (featured !== null) {
    where.push('featured = ?');
    params.push(featured);
  }
  if (exclude) {
    where.push('id != ?');
    params.push(clampInt(exclude, 1, 1e12, 0));
  }
  const whereSql = where.join(' AND ');

  const countRow = await env.DB.prepare(`SELECT COUNT(*) AS total FROM articles WHERE ${whereSql}`).bind(...params).first();
  // Newest first across every source: ITFIS imports are streamed hourly, so
  // they must be able to take the top of "Latest News" (and the home hero).
  const rows = await env.DB.prepare(
    `SELECT id, title, description, thumbnail, category, featured, source_url, source_name, published_at, is_automated,
            LENGTH(COALESCE(content, '')) AS content_length
     FROM articles WHERE ${whereSql}
     ORDER BY published_at DESC, featured DESC, id DESC
     LIMIT ? OFFSET ?`
  ).bind(...params, limit, (page - 1) * limit).all();

  return json({ articles: rows.results || [], total: countRow?.total || 0, page, limit });
}

async function getArticle(env, path) {
  const id = Number(path.split('/')[3]);
  const row = await env.DB.prepare(
    `SELECT id, title, description, content, thumbnail, category, featured,
            source_url, source_name, published_at, created_at, updated_at, is_automated
     FROM articles WHERE id = ? AND status = 'published'`
  ).bind(id).first();
  if (!row) return json({ error: 'not_found' }, 404);

  const relatedRows = (await env.DB.prepare(
    `SELECT id, title, description, thumbnail, category, published_at,
            LENGTH(COALESCE(content, '')) AS content_length
     FROM articles WHERE status = 'published' AND category = ? AND id != ?
     ORDER BY published_at DESC, id DESC LIMIT 3`
  ).bind(row.category, id).all()).results || [];
  // 同カテゴリで3件に満たない場合は最新記事で補完する
  if (relatedRows.length < 3) {
    const seen = new Set([id, ...relatedRows.map((r) => r.id)]);
    const fill = (await env.DB.prepare(
      `SELECT id, title, description, thumbnail, category, published_at,
              LENGTH(COALESCE(content, '')) AS content_length
       FROM articles WHERE status = 'published' AND id != ?
       ORDER BY published_at DESC, id DESC LIMIT 10`
    ).bind(id).all()).results || [];
    for (const r of fill) {
      if (relatedRows.length >= 3) break;
      if (!seen.has(r.id)) relatedRows.push(r);
    }
  }

  // 前後記事（公開順。prev=古い方、next=新しい方）
  const stamp = row.published_at || row.created_at || '';
  const prev = await env.DB.prepare(
    `SELECT id, title, thumbnail, category, published_at FROM articles
      WHERE status = 'published'
        AND (COALESCE(published_at, created_at, '') < ?
             OR (COALESCE(published_at, created_at, '') = ? AND id < ?))
      ORDER BY COALESCE(published_at, created_at, '') DESC, id DESC LIMIT 1`
  ).bind(stamp, stamp, id).first().catch(() => null);
  const next = await env.DB.prepare(
    `SELECT id, title, thumbnail, category, published_at FROM articles
      WHERE status = 'published'
        AND (COALESCE(published_at, created_at, '') > ?
             OR (COALESCE(published_at, created_at, '') = ? AND id > ?))
      ORDER BY COALESCE(published_at, created_at, '') ASC, id ASC LIMIT 1`
  ).bind(stamp, stamp, id).first().catch(() => null);

  // 同じ話題の過去記事（タイトル/概要の語の重なりで束ねる。同カテゴリだけでは束ねない）
  let topic = { articles: [], change: '' };
  try {
    const pool = (await env.DB.prepare(
      `SELECT id, title, description, thumbnail, category, published_at, created_at, source_name
       FROM articles WHERE status = 'published' AND id != ?
       ORDER BY published_at DESC, id DESC LIMIT 200`
    ).bind(id).all()).results || [];
    const scored = pool
      .map((r) => ({ ...r, ...scoreTopic(row, r) }))
      .filter((r) => r.distinctive >= 1 && r.score >= 6 && r.shared.length >= 2)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5)
      .sort((a, b) => String(a.published_at || a.created_at).localeCompare(String(b.published_at || b.created_at)));
    const previous = [...scored].reverse().find(
      (r) => String(r.published_at || r.created_at || '') < String(row.published_at || row.created_at || '')
    );
    topic = {
      articles: scored.map(({ score, shared, distinctive, ...r }) => r),
      change: previous ? topicChange(row, previous) : '',
    };
  } catch { /* topic bundle is best-effort */ }

  const corrections = await listCorrections(env, id);
  return json({
    article: { ...row, generated_at: row.is_automated ? row.created_at : null },
    related: relatedRows,
    prev: prev || null,
    next: next || null,
    topic,
    corrections,
  });
}

async function listCategories(env) {
  const rows = await env.DB.prepare(
    `SELECT c.id, c.name, c.name_en, c.slug, c.sort_order,
       (SELECT COUNT(*) FROM articles a WHERE a.category = c.slug AND a.status = 'published') AS article_count
     FROM categories c ORDER BY c.sort_order ASC, c.id ASC`
  ).all();
  return json({ categories: rows.results || [] });
}

async function searchArticles(env, url) {
  const q = String(url.searchParams.get('q') || '').trim();
  if (!q) return json({ articles: [], total: 0, q: '' });
  if (q.length > 100) return json({ error: 'query_too_long' }, 400);
  const limit = clampInt(url.searchParams.get('limit'), 1, 50, 50);
  // LIKE のワイルドカードを無効化して文字どおり検索する
  const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
  const rows = await env.DB.prepare(
    `SELECT id, title, description, thumbnail, category, featured, source_name, published_at,
            LENGTH(COALESCE(content, '')) AS content_length
     FROM articles WHERE status = 'published'
       AND (title LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\'
         OR content LIKE ? ESCAPE '\\' OR category LIKE ? ESCAPE '\\')
     ORDER BY published_at DESC, featured DESC, id DESC LIMIT ?`
  ).bind(like, like, like, like, limit).all();
  return json({ articles: rows.results || [], total: (rows.results || []).length, q });
}

// ============================================================
// Admin API: stats & articles
// ============================================================

async function adminStats(env) {
  const total = await env.DB.prepare('SELECT COUNT(*) AS c FROM articles').first();
  const published = await env.DB.prepare("SELECT COUNT(*) AS c FROM articles WHERE status = 'published'").first();
  const drafts = await env.DB.prepare("SELECT COUNT(*) AS c FROM articles WHERE status = 'draft'").first();
  const featured = await env.DB.prepare('SELECT COUNT(*) AS c FROM articles WHERE featured = 1').first();
  const latest = await env.DB.prepare(
    `SELECT id, title, category, status, featured, published_at, updated_at
     FROM articles ORDER BY updated_at DESC, id DESC LIMIT 5`
  ).all();
  const automation = await getAutomationStatus(env);
  // Push subscriber counts (tables may not exist yet on a fresh DB).
  const countOf = async (sql) => {
    try {
      const row = await env.DB.prepare(sql).first();
      return row?.c || 0;
    } catch { return 0; }
  };
  let topViews = [];
  try {
    const tv = await env.DB.prepare(
      `SELECT v.article_id AS id, a.title AS title, v.count AS count
       FROM article_views v JOIN articles a ON a.id = v.article_id
       ORDER BY v.count DESC, v.article_id DESC LIMIT 10`
    ).all();
    topViews = tv.results || [];
  } catch { /* table not created yet */ }
  // 日別閲覧（直近14日、JST。データが無い日は0で埋める）
  let dailyViews = [];
  try {
    const dv = await env.DB.prepare(
      'SELECT day, count FROM article_view_daily ORDER BY day DESC LIMIT 14'
    ).all();
    const byDay = Object.fromEntries((dv.results || []).map((x) => [x.day, x.count]));
    const todayJst = new Date(Date.now() + 9 * 60 * 60 * 1000);
    for (let i = 13; i >= 0; i--) {
      const d = new Date(todayJst.getTime() - i * 86400000).toISOString().slice(0, 10);
      dailyViews.push({ day: d, count: byDay[d] || 0 });
    }
  } catch { /* table not created yet */ }
  // カテゴリ別閲覧（累計）
  let categoryViews = [];
  try {
    const cv = await env.DB.prepare(
      `SELECT a.category AS category, SUM(v.count) AS count
       FROM article_views v JOIN articles a ON a.id = v.article_id
       GROUP BY a.category ORDER BY count DESC`
    ).all();
    categoryViews = cv.results || [];
  } catch { /* table not created yet */ }
  let lastPush = null;
  try {
    lastPush = await env.DB.prepare(
      'SELECT article_id, sent_at FROM web_push_notifications ORDER BY sent_at DESC LIMIT 1'
    ).first();
  } catch { /* table not created yet */ }
  return json({
    stats: {
      total: total?.c || 0,
      published: published?.c || 0,
      drafts: drafts?.c || 0,
      featured: featured?.c || 0,
      webPushSubscribers: await countOf('SELECT COUNT(*) AS c FROM web_push_subscriptions'),
      androidPushDevices: await countOf('SELECT COUNT(*) AS c FROM push_devices'),
      supportClicks: await env.DB.prepare('SELECT place, count FROM support_clicks').all()
        .then((r) => Object.fromEntries((r.results || []).map((x) => [x.place, x.count])))
        .catch(() => ({})),
      lastPushArticleId: lastPush?.article_id || null,
      lastPushAt: lastPush?.sent_at || null,
    },
    latest: latest.results || [],
    topViews,
    dailyViews,
    categoryViews,
    automation,
  });
}

async function adminListArticles(env, url) {
  const status = url.searchParams.get('status');
  const q = String(url.searchParams.get('q') || '').trim();
  const conds = [];
  const params = [];
  if (status === 'draft' || status === 'published') {
    conds.push('status = ?');
    params.push(status);
  }
  if (q) {
    conds.push('(title LIKE ? OR description LIKE ?)');
    params.push(`%${q}%`, `%${q}%`);
  }
  const whereSql = conds.length ? ` WHERE ${conds.join(' AND ')}` : '';
  const rows = await env.DB.prepare(
    `SELECT id, title, description, thumbnail, category, status, featured,
            source_name, published_at, created_at, updated_at
     FROM articles${whereSql} ORDER BY updated_at DESC, id DESC LIMIT 200`
  ).bind(...params).all();
  return json({ articles: rows.results || [] });
}

async function adminGetArticle(env, path) {
  const id = Number(path.split('/')[4]);
  const row = await env.DB.prepare('SELECT * FROM articles WHERE id = ?').bind(id).first();
  if (!row) return json({ error: 'not_found' }, 404);
  return json({ article: row });
}

async function adminCreateArticle(env, request) {
  const body = await readBodyJson(request);
  const data = validateArticleInput(body);
  if (data.error) return json({ error: data.error }, 400);

  let held = null;
  if (data.status === 'published' && data.sourceUrl) {
    const check = await checkSourceAlive(data.sourceUrl);
    if (!check.ok) { held = check.reason; data.status = 'draft'; }
  }
  const publishedAt = normalizeTimestamp(data.publishedAt) || (data.status === 'published' ? nowISO() : null);
  const res = await env.DB.prepare(
    `INSERT INTO articles
       (title, description, content, thumbnail, category, status, featured,
        source_url, source_name, published_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    data.title, data.description, data.content, data.thumbnail, data.category,
    data.status, data.featured, data.sourceUrl, data.sourceName, publishedAt,
    nowISO(), nowISO()
  ).run();
  const articleId = Number(res.meta.last_row_id);
  // 公開された記事は Android アプリ / Web Push へ通知（ベストエフォート）
  if (data.status === 'published') {
    await notifyArticlePublished(env, articleId);
    await notifyArticlePublishedWeb(env, articleId).catch(() => {});
  }
  if (held) await recordCorrection(env, articleId, `出典リンク切れのため公開を保留（${held}）`);
  return json({ ok: true, id: articleId, held: !!held, heldReason: held }, 201);
}

async function adminUpdateArticle(env, request, path) {
  const id = Number(path.split('/')[4]);
  const existing = await env.DB.prepare('SELECT * FROM articles WHERE id = ?').bind(id).first();
  if (!existing) return json({ error: 'not_found' }, 404);

  const body = await readBodyJson(request);
  const data = validateArticleInput(body);
  if (data.error) return json({ error: data.error }, 400);

  let held = null;
  if (data.status === 'published' && data.sourceUrl) {
    const check = await checkSourceAlive(data.sourceUrl);
    if (!check.ok) { held = check.reason; data.status = 'draft'; }
  }
  const publishedAt = normalizeTimestamp(data.publishedAt) || (data.status === 'published' && !existing.published_at ? nowISO() : normalizeTimestamp(existing.published_at));
  await env.DB.prepare(
    `UPDATE articles SET title=?, description=?, content=?, thumbnail=?, category=?, status=?,
       featured=?, source_url=?, source_name=?, published_at=?, updated_at=? WHERE id=?`
  ).bind(
    data.title, data.description, data.content, data.thumbnail, data.category,
    data.status, data.featured, data.sourceUrl, data.sourceName, publishedAt,
    nowISO(), id
  ).run();
  // 下書き→公開になった記事は Android アプリ / Web Push へ通知（ベストエフォート）
  if (data.status === 'published' && existing.status !== 'published') {
    await notifyArticlePublished(env, id);
    await notifyArticlePublishedWeb(env, id).catch(() => {});
  }
  // 訂正履歴: 公開済み記事の本文・見出し・出典が変わったら記録する
  if (existing.status === 'published') {
    const changed = [];
    if (existing.title !== data.title) changed.push('見出し');
    if ((existing.description || '') !== data.description) changed.push('概要');
    if ((existing.content || '') !== data.content) changed.push('本文');
    if ((existing.source_url || null) !== data.sourceUrl || (existing.source_name || null) !== data.sourceName) changed.push('出典');
    if (changed.length) await recordCorrection(env, id, `${changed.join('・')}を修正`);
  }
  if (held) await recordCorrection(env, id, `出典リンク切れのため公開を保留（${held}）`);
  return json({ ok: true, id, held: !!held, heldReason: held });
}

async function adminDeleteArticle(env, path) {
  const id = Number(path.split('/')[4]);
  const row = await env.DB.prepare('SELECT thumbnail FROM articles WHERE id = ?').bind(id).first();
  if (!row) return json({ error: 'not_found' }, 404);

  await env.DB.prepare('DELETE FROM articles WHERE id = ?').bind(id).run();

  // Best-effort cleanup of the R2 object for thumbnails we manage
  if (env.IMAGES && row.thumbnail && row.thumbnail.startsWith('/api/images/')) {
    const key = row.thumbnail.slice('/api/images/'.length);
    await env.IMAGES.delete(key).catch(() => {});
  }
  return json({ ok: true });
}

function validateArticleInput(body) {
  const status = body?.status === 'published' ? 'published' : 'draft';
  const title = String(body?.title || '').trim();
  if (!title) return { error: 'title_required' };
  return {
    title: title.slice(0, 200),
    description: String(body?.description || '').slice(0, 2000),
    content: String(body?.content || '').slice(0, 100000),
    thumbnail: String(body?.thumbnail || '').slice(0, 1000),
    category: String(body?.category || 'other').trim().slice(0, 50),
    status,
    featured: body?.featured ? 1 : 0,
    sourceUrl: String(body?.sourceUrl || '').slice(0, 1000) || null,
    sourceName: String(body?.sourceName || '').slice(0, 200) || null,
    publishedAt: body?.publishedAt ? String(body.publishedAt).slice(0, 32) : null,
  };
}

// ============================================================
// Admin API: R2 image upload / serving
// ============================================================

async function adminUpload(env, request) {
  if (!env.IMAGES) {
    return json({ error: 'r2_disabled', message: 'R2 storage is not configured yet. Enable R2 in the Cloudflare Dashboard first.' }, 503);
  }
  const body = await readBodyJson(request);
  const contentType = String(body?.contentType || '').toLowerCase();
  const data = String(body?.data || '');
  if (!ALLOWED_UPLOAD_TYPES.includes(contentType)) {
    return json({ error: 'invalid_type', message: 'Only PNG / JPEG / WebP / GIF images are allowed' }, 400);
  }
  if (!data) return json({ error: 'no_data' }, 400);

  let bytes;
  try {
    bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  } catch {
    return json({ error: 'invalid_data' }, 400);
  }
  if (bytes.byteLength > MAX_UPLOAD_BYTES) {
    return json({ error: 'too_large', message: 'Image exceeds 5 MB limit' }, 413);
  }

  const ext = (contentType.split('/')[1] || 'png').replace('jpeg', 'jpg');
  const key = `uploads/${Date.now()}-${Math.random().toString(36).slice(2, 10)}.${ext}`;
  await env.IMAGES.put(key, bytes, {
    httpMetadata: { contentType, cacheControl: 'public, max-age=31536000, immutable' },
  });
  return json({ ok: true, url: `/api/images/${key}` }, 201);
}

async function serveImage(request, env, key) {
  if (!env.IMAGES) {
    return json({ error: 'r2_disabled' }, 503);
  }
  if (!key || !/^[a-zA-Z0-9/._-]+$/.test(key) || key.includes('..')) {
    return json({ error: 'not_found' }, 404);
  }
  const obj = await env.IMAGES.get(key);
  if (!obj) return json({ error: 'not_found' }, 404);

  const etag = obj.httpEtag;
  if (request.headers.get('If-None-Match') === etag) {
    return new Response(null, { status: 304, headers: { ETag: etag } });
  }
  return new Response(obj.body, {
    headers: {
      'Content-Type': obj.httpMetadata?.contentType || 'application/octet-stream',
      'Cache-Control': obj.httpMetadata?.cacheControl || 'public, max-age=86400',
      ETag: etag,
    },
  });
}

// ============================================================
// Article translation (Gemini — separate key/model from auto-posting)
// ============================================================

const TRANSLATION_MODEL_DEFAULT = 'gemini-3.1-flash-lite';

async function translateArticle(request, env) {
  const apiKey = env.TRANSLATION_API_KEY;
  if (!apiKey) return json({ error: 'translation_not_configured' }, 503);
  const body = await readBodyJson(request);
  const text = String((body && body.text) || '').trim();
  const target = String((body && body.target) || 'en').trim();
  if (!text) return json({ error: 'empty_text' }, 400);
  if (text.length > 20000) return json({ error: 'text_too_long' }, 400);
  const model = env.TRANSLATION_MODEL || TRANSLATION_MODEL_DEFAULT;
  const langName = target === 'ja' ? 'Japanese' : 'English';

  const prompt =
    `You are a professional news translator. Translate the following news article into ${langName}.\n` +
    `Keep the markdown-ish structure: keep lines starting with ## as headings, keep '- ' list items, keep blank lines between paragraphs.\n` +
    `Keep URLs and **bold** markers unchanged. Do not add commentary.\n` +
    `Return ONLY the translated text.\n\n` +
    `ARTICLE:\n${text}`;

  try {
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.3, maxOutputTokens: 16384 },
        }),
      }
    );
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      return json({ error: 'translate_failed', message: `HTTP ${resp.status} ${errText.slice(0, 200)}` }, 502);
    }
    const data = await resp.json();
    const translated =
      (((data.candidates && data.candidates[0] && data.candidates[0].content) || {}).parts || [])
        .map((p) => p.text || '')
        .join('')
        .trim();
    if (!translated) return json({ error: 'empty_translation' }, 502);
    return json({ translated });
  } catch (err) {
    return json({ error: 'translate_failed', message: String((err && err.message) || err).slice(0, 200) }, 502);
  }
}

// ============================================================
// OGP link preview (for link cards in article content)
// ============================================================

function ogpDecodeEntities(s) {
  return String(s || '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCharCode(parseInt(h, 16)));
}

async function fetchOgpPreview(url) {
  const raw = (url.searchParams.get('url') || '').trim();
  let target;
  try { target = new URL(raw); } catch (_) { return json({ error: 'invalid_url' }, 400); }
  if (!/^https?:$/.test(target.protocol)) return json({ error: 'invalid_url' }, 400);
  // SSRF guard: block localhost / private / link-local hosts.
  const host = target.hostname.toLowerCase();
  if (
    host === 'localhost' || host.endsWith('.local') ||
    /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.)/.test(host) ||
    host === '[::1]' || host.startsWith('fe80:')
  ) {
    return json({ error: 'blocked' }, 400);
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const resp = await fetch(target.toString(), {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; INFOLD-OGP/1.0)' },
      redirect: 'follow',
      signal: controller.signal,
    });
    clearTimeout(timer);
    const ct = resp.headers.get('content-type') || '';
    if (!ct.includes('text/html')) return json({ url: target.toString(), title: '', description: '', image: '' });
    const html = (await resp.text()).slice(0, 300000);
    const grab = (prop) => {
      const re = new RegExp('<meta[^>]+(?:property|name)=["\']' + prop + '["\'][^>]*content=["\']([^"\']*)["\']', 'i');
      const m = html.match(re);
      return m ? ogpDecodeEntities(m[1]).trim() : '';
    };
    const title = grab('og:title') || grab('twitter:title') || (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]?.trim().slice(0, 200) || '';
    const description = grab('og:description') || grab('twitter:description') || grab('description');
    let image = grab('og:image') || grab('twitter:image');
    if (image && /^\/\//.test(image)) image = 'https:' + image;
    else if (image && !/^https?:\/\//i.test(image)) image = new URL(image, target).toString();
    return json({ url: target.toString(), title: title.slice(0, 200), description: description.slice(0, 300), image });
  } catch (err) {
    return json({ error: 'fetch_failed', message: String((err && err.message) || err).slice(0, 200) }, 502);
  }
}

// ============================================================
// Admin API: categories
// ============================================================

async function adminCreateCategory(env, request) {
  const body = await readBodyJson(request);
  const name = String(body?.name || '').trim();
  const nameEn = String(body?.nameEn || '').trim() || name;
  const slug = String(body?.slug || '').trim() || slugify(name);
  if (!name || !slug) return json({ error: 'invalid_request' }, 400);
  try {
    const res = await env.DB.prepare(
      `INSERT INTO categories (name, name_en, slug, sort_order)
       VALUES (?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM categories))`
    ).bind(name, nameEn, slug).run();
    return json({ ok: true, id: Number(res.meta.last_row_id) }, 201);
  } catch (err) {
    return json({ error: 'duplicate_slug', message: String(err?.message || '') }, 409);
  }
}

async function adminUpdateCategory(env, request, path) {
  const id = Number(path.split('/')[4]);
  const body = await readBodyJson(request);
  const name = String(body?.name || '').trim();
  const nameEn = String(body?.nameEn || '').trim() || name;
  const slug = String(body?.slug || '').trim();
  if (!name || !slug) return json({ error: 'invalid_request' }, 400);
  const res = await env.DB.prepare(
    'UPDATE categories SET name=?, name_en=?, slug=?, sort_order=? WHERE id=?'
  ).bind(name, nameEn, slug, clampInt(body?.sortOrder, 0, 1000, 0), id).run();
  if (res.meta.changes === 0) return json({ error: 'not_found' }, 404);
  return json({ ok: true });
}

async function adminDeleteCategory(env, path) {
  const id = Number(path.split('/')[4]);
  const res = await env.DB.prepare('DELETE FROM categories WHERE id=?').bind(id).run();
  if (res.meta.changes === 0) return json({ error: 'not_found' }, 404);
  return json({ ok: true });
}

// ============================================================
// OGP / Twitter Card（リンクカード）
// ------------------------------------------------------------
// X のクローラーは JavaScript を実行しないため、Workers 側で D1 から
// 記事情報を引き、HTML の <head> に meta を埋め込んで返す。
// ・canonical / og:url / 画像URL は「実際にアクセスされたホスト」の絶対URL
//   （正規ドメイン https://infold.f5.si に統一）
// ・記事 / カテゴリ / 記事一覧 / ホームでタイトル・説明・画像を切り替える
// ・画像が無い / 不正な場合は INFOLD ブランド画像 (1200x630) にフォールバック
// ============================================================
const SITE_NAME = 'INFOLD';
const FALLBACK_IMAGE_PATH = '/ogp.png';
// 画像のない記事のリンク画像: カテゴリ色グラデーションの INFOLD 画像
// （サムネイルの SVG と同じデザインを PNG 化したもの。SVG は og:image に使えない）
const OG_CATEGORY_SLUGS = ['it', 'ai', 'windows', 'android', 'apple', 'web', 'programming', 'other'];
function categoryOgImage(origin, slug) {
  const s = OG_CATEGORY_SLUGS.includes(slug) ? slug : 'other';
  return origin + '/og/' + s + '.png';
}
const DEFAULT_TITLE = 'INFOLD | テクノロジーニュースメディア';
const DEFAULT_DESC =
  'INFOLDは、IT・AI・テクノロジーの最新ニュースを分野ごとに整理して届けるニュースメディアです。Technology, Clearly.';

function escAttr(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** <head> 内の meta を置き換える（無ければ </head> 直前に追加） */
function setMetaTag(html, attr, key, content) {
  const tag = '<meta ' + attr + '="' + key + '" content="' + escAttr(content) + '">';
  const re = new RegExp('<meta ' + attr + '="' + key + '"[^>]*>');
  if (re.test(html)) return html.replace(re, tag);
  return html.replace('</head>', tag + '\n</head>');
}

/** <head> 内の meta を削除する */
function removeMetaTag(html, attr, key) {
  return html.replace(new RegExp('<meta ' + attr + '="' + key + '"[^>]*>\\s*', 'g'), '');
}

/** 画像URLを絶対URLに直す。data: / 空 / 不正な URL は null（フォールバックへ） */
function absoluteImageUrl(src, origin) {
  const raw = String(src || '').trim();
  if (!raw || /^data:/i.test(raw) || /^javascript:/i.test(raw)) return null;
  let u;
  try {
    if (/^\/\//.test(raw)) u = new URL('https:' + raw);
    else if (/^https?:\/\//i.test(raw)) u = new URL(raw);
    else u = new URL(raw, origin + '/');
  } catch (err) {
    return null;
  }
  if (!/^https?:$/.test(u.protocol)) return null;
  return u.toString();
}

function textOr(value, fallback, max) {
  const s = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  if (!s) return fallback;
  return s.slice(0, max || 200);
}

/** パスごとのカード情報を作る（D1 は読める範囲で失敗を無視） */
async function buildCardMeta(env, url, path) {
  // Always use the canonical origin, never the request host (workers.dev
  // or an old domain would otherwise leak into canonical / og:url).
  const origin = SITE_ORIGIN;
  const brandImage = origin + FALLBACK_IMAGE_PATH;
  const meta = {
    type: 'website',
    title: DEFAULT_TITLE,
    desc: DEFAULT_DESC,
    image: brandImage,
    canonical: origin + (path || '/'),
    imageIsBrand: true,
  };

  const articleMatch = /^\/article\/(\d+)\/?$/.exec(path || '');
  if (articleMatch && env.DB) {
    let article = null;
    try {
      article = await env.DB.prepare(
        "SELECT title, description, thumbnail, category, published_at, updated_at FROM articles WHERE id = ? AND status = 'published'"
      ).bind(Number(articleMatch[1])).first();
    } catch (err) {
      article = null;
    }
    if (article && article.title) {
      const ownImage = absoluteImageUrl(article.thumbnail, origin);
      const image = ownImage || categoryOgImage(origin, article.category);
      const canonical = origin + '/article/' + articleMatch[1];
      const isoOrNull = normalizeTimestamp;
      const published = isoOrNull(article.published_at);
      const modified = isoOrNull(article.updated_at) || published;
      const jsonLd = {
        '@context': 'https://schema.org',
        '@type': 'NewsArticle',
        headline: textOr(article.title, DEFAULT_TITLE, 200),
        description: textOr(article.description, DEFAULT_DESC, 300),
        image: [image],
        author: { '@type': 'Organization', name: SITE_NAME, url: origin },
        publisher: {
          '@type': 'Organization',
          name: SITE_NAME,
          url: origin,
          logo: { '@type': 'ImageObject', url: brandImage },
        },
        mainEntityOfPage: { '@type': 'WebPage', '@id': canonical },
      };
      if (published) jsonLd.datePublished = published;
      if (modified) jsonLd.dateModified = modified;
      // article:* meta と BreadcrumbList 用にカテゴリ名を引く（失敗しても致命的ではない）
      let section = '';
      try {
        const catRow = await env.DB.prepare(
          'SELECT name FROM categories WHERE slug = ?'
        ).bind(article.category || '').first();
        if (catRow && catRow.name) section = textOr(catRow.name, '', 60);
      } catch (_) { /* section は無くてもよい */ }
      const breadcrumbItems = [
        { '@type': 'ListItem', position: 1, name: SITE_NAME, item: origin + '/' },
      ];
      if (section && article.category) {
        breadcrumbItems.push({
          '@type': 'ListItem', position: 2, name: section,
          item: origin + '/category/' + encodeURIComponent(article.category),
        });
      }
      breadcrumbItems.push({
        '@type': 'ListItem', position: breadcrumbItems.length + 1,
        name: textOr(article.title, DEFAULT_TITLE, 200), item: canonical,
      });
      const breadcrumbLd = {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: breadcrumbItems,
      };
      let prevUrl = null;
      let nextUrl = null;
      try {
        const stamp = article.published_at || '';
        const prevRow = await env.DB.prepare(
          `SELECT id FROM articles WHERE status = 'published'
             AND (COALESCE(published_at, created_at, '') < ?
                  OR (COALESCE(published_at, created_at, '') = ? AND id < ?))
           ORDER BY COALESCE(published_at, created_at, '') DESC, id DESC LIMIT 1`
        ).bind(stamp, stamp, Number(articleMatch[1])).first();
        const nextRow = await env.DB.prepare(
          `SELECT id FROM articles WHERE status = 'published'
             AND (COALESCE(published_at, created_at, '') > ?
                  OR (COALESCE(published_at, created_at, '') = ? AND id > ?))
           ORDER BY COALESCE(published_at, created_at, '') ASC, id ASC LIMIT 1`
        ).bind(stamp, stamp, Number(articleMatch[1])).first();
        if (prevRow) prevUrl = origin + '/article/' + prevRow.id;
        if (nextRow) nextUrl = origin + '/article/' + nextRow.id;
      } catch (_) { /* rel=prev/next は無くても致命的ではない */ }
      return {
        prevUrl,
        nextUrl,
        type: 'article',
        title: textOr(article.title, DEFAULT_TITLE, 120) + ' | ' + SITE_NAME,
        desc: textOr(article.description, DEFAULT_DESC, 300),
        image,
        canonical,
        imageIsBrand: !ownImage,
        jsonLd,
        breadcrumbLd,
        articleMeta: { published, modified, section },
      };
    }
    return meta;
  }

  const categoryMatch = /^\/category\/([^/]+)\/?$/.exec(path || '');
  if (categoryMatch && env.DB) {
    let category = null;
    try {
      category = await env.DB.prepare(
        'SELECT name, name_en, slug FROM categories WHERE slug = ?'
      ).bind(decodeURIComponent(categoryMatch[1])).first();
    } catch (err) {
      category = null;
    }
    if (category && category.name) {
      const name = textOr(category.name, category.slug, 60);
      return {
        type: 'website',
        title: name + ' の最新ニュース | ' + SITE_NAME,
        desc: textOr(category.name_en, '', 60)
          ? name + ' / ' + category.name_en + ' — ' + DEFAULT_DESC
          : name + ' カテゴリの最新ニュース。' + DEFAULT_DESC,
        image: categoryOgImage(origin, category.slug),
        canonical: origin + '/category/' + encodeURIComponent(category.slug || categoryMatch[1]),
        imageIsBrand: true,
        feed: {
          href: origin + '/category/' + encodeURIComponent(category.slug) + '/rss.xml',
          title: 'INFOLD | ' + name + ' RSS',
        },
      };
    }
    return meta;
  }

  if (path === '/articles' || path === '/articles/') {
    return {
      ...meta,
      title: '最新ニュース一覧 | ' + SITE_NAME,
      desc: 'IT・AI・Windows・Android・Apple・Web・プログラミングの最新ニュース一覧。' + DEFAULT_DESC,
      canonical: origin + '/articles',
    };
  }

  if (path === '/search' || path === '/search/') {
    return {
      ...meta,
      title: '検索 | ' + SITE_NAME,
      desc: 'INFOLDの記事を検索。' + DEFAULT_DESC,
      canonical: origin + '/search',
    };
  }

  return meta;
}

async function htmlResponse(assetResp, env, url, path, statusOverride) {
  const headers = new Headers(assetResp.headers);
  headers.set('Cache-Control', 'no-cache, must-revalidate');
  // HTML でなければそのまま返す
  if (!(assetResp.headers.get('content-type') || '').includes('text/html')) {
    return new Response(assetResp.body, { status: assetResp.status, headers });
  }

  const meta = await buildCardMeta(env, url, path);
  if (statusOverride === 404) {
    meta.title = 'ページが見つかりません | ' + SITE_NAME;
    meta.desc = 'お探しのページは存在しないか、移動しました。';
    meta.canonical = SITE_ORIGIN + '/';
  }
  let html = await assetResp.text();
  // 支援導線スイッチ: SUPPORT_ENABLED="false" のときだけ非表示（既定は表示）
  const supportOn = env.SUPPORT_ENABLED !== 'false';
  html = html.replace(/<html([^>]*)>/, '<html$1 data-support="' + (supportOn ? '1' : '0') + '">');

  html = setMetaTag(html, 'property', 'og:type', meta.type);
  html = setMetaTag(html, 'property', 'og:site_name', SITE_NAME);
  html = setMetaTag(html, 'property', 'og:locale', 'ja_JP');
  html = setMetaTag(html, 'property', 'og:locale:alternate', 'en_US');
  html = setMetaTag(html, 'property', 'og:title', meta.title);
  html = setMetaTag(html, 'property', 'og:description', meta.desc);
  html = setMetaTag(html, 'property', 'og:url', meta.canonical);
  html = setMetaTag(html, 'property', 'og:image', meta.image);
  html = setMetaTag(html, 'property', 'og:image:alt', meta.title);
  if (meta.imageIsBrand) {
    html = setMetaTag(html, 'property', 'og:image:width', '1200');
    html = setMetaTag(html, 'property', 'og:image:height', '630');
  } else {
    // 記事の実画像は 1200x630 とは限らないので誤ったヒントを出さない
    html = removeMetaTag(html, 'property', 'og:image:width');
    html = removeMetaTag(html, 'property', 'og:image:height');
  }
  html = setMetaTag(html, 'name', 'twitter:card', 'summary_large_image');
  html = setMetaTag(html, 'name', 'twitter:title', meta.title);
  html = setMetaTag(html, 'name', 'twitter:description', meta.desc);
  html = setMetaTag(html, 'name', 'twitter:image', meta.image);
  html = setMetaTag(html, 'name', 'twitter:url', meta.canonical);
  html = setMetaTag(html, 'name', 'description', meta.desc);
  // Admin and search-result pages must not be indexed. Everywhere else
  // (top, articles, categories) carries no robots meta at all.
  if (path === '/admin' || path.startsWith('/admin/') || path === '/search') {
    html = setMetaTag(html, 'name', 'robots', 'noindex, nofollow');
  } else {
    html = removeMetaTag(html, 'name', 'robots');
  }
  html = html.replace(/<link rel="canonical" href="[^"]*">/, '<link rel="canonical" href="' + escAttr(meta.canonical) + '">');
  html = html.replace(/<title>[\s\S]*?<\/title>/, '<title>' + escAttr(meta.title) + '</title>');
  if (meta.articleMeta) {
    if (meta.articleMeta.published) html = setMetaTag(html, 'property', 'article:published_time', meta.articleMeta.published);
    if (meta.articleMeta.modified) html = setMetaTag(html, 'property', 'article:modified_time', meta.articleMeta.modified);
    if (meta.articleMeta.section) html = setMetaTag(html, 'property', 'article:section', meta.articleMeta.section);
  } else {
    html = removeMetaTag(html, 'property', 'article:published_time');
    html = removeMetaTag(html, 'property', 'article:modified_time');
    html = removeMetaTag(html, 'property', 'article:section');
  }
  if (meta.jsonLd) {
    const ld = JSON.stringify(meta.jsonLd).replace(/</g, '\\u003c');
    html = html.replace('</head>', '<script type="application/ld+json">' + ld + '</script>\n</head>');
  }
  if (meta.breadcrumbLd) {
    const ld = JSON.stringify(meta.breadcrumbLd).replace(/</g, '\\u003c');
    html = html.replace('</head>', '<script type="application/ld+json">' + ld + '</script>\n</head>');
  }
  if (meta.feed) {
    // カテゴリページでは autodiscovery をカテゴリ別フィードに向ける
    html = html.replace(
      /<link rel="alternate" type="application\/rss\+xml"[^>]*>/,
      '<link rel="alternate" type="application/rss+xml" title="' + escAttr(meta.feed.title) +
        '" href="' + escAttr(meta.feed.href) + '">'
    );
  }
  if (!/rel="alternate" type="application\/rss\+xml"/.test(html)) {
    html = html.replace('</head>',
      '<link rel="alternate" type="application/rss+xml" title="INFOLD RSS" href="' + SITE_ORIGIN + '/rss.xml">\n</head>');
  }
  if (!/rel="alternate" type="application\/feed\+json"/.test(html)) {
    html = html.replace('</head>',
      '<link rel="alternate" type="application/feed+json" title="INFOLD JSON Feed" href="' + SITE_ORIGIN + '/feed.json">\n</head>');
  }
  if (!/rel="search" type="application\/opensearchdescription\+xml"/.test(html)) {
    html = html.replace('</head>',
      '<link rel="search" type="application/opensearchdescription+xml" title="INFOLD" href="/opensearch.xml">\n</head>');
  }
  if (path === '/' || path === '') {
    const websiteLd = {
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: SITE_NAME,
      url: SITE_ORIGIN + '/',
      potentialAction: {
        '@type': 'SearchAction',
        target: {
          '@type': 'EntryPoint',
          urlTemplate: SITE_ORIGIN + '/search?q={search_term_string}',
        },
        'query-input': 'required name=search_term_string',
      },
    };
    const ld = JSON.stringify(websiteLd).replace(/</g, '\\u003c');
    html = html.replace('</head>', '<script type="application/ld+json">' + ld + '</script>\n</head>');
  }
  const relLinks =
    (meta.prevUrl ? '<link rel="prev" href="' + escAttr(meta.prevUrl) + '">\n' : '') +
    (meta.nextUrl ? '<link rel="next" href="' + escAttr(meta.nextUrl) + '">\n' : '');
  if (relLinks) html = html.replace('</head>', relLinks + '</head>');

  headers.delete('Content-Length');
  headers.set('Content-Type', 'text/html; charset=utf-8');
  return new Response(html, { status: statusOverride || assetResp.status, headers });
}

// ============================================================
// 記事閲覧数（重複抑制つき）
// ・同一閲覧者（IP+UAのSHA-256ハッシュのみ保存、生IPは保存しない）が
//   同じ記事を30分以内に再表示しても数えない
// ・テーブルは自動作成（既存の作法に合わせる）
// ============================================================
const VIEW_DEDUP_MS = 30 * 60 * 1000;
async function ensureViewTables(env) {
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS article_views (
       article_id INTEGER PRIMARY KEY, count INTEGER NOT NULL DEFAULT 0, updated_at TEXT
     )`
  ).run();
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS article_view_daily (
       day TEXT PRIMARY KEY, count INTEGER NOT NULL DEFAULT 0
     )`
  ).run();
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS article_view_dedup (
       article_id INTEGER NOT NULL, viewer_hash TEXT NOT NULL, last_at INTEGER NOT NULL,
       PRIMARY KEY (article_id, viewer_hash)
     )`
  ).run();
}
async function recordArticleView(request, env, id) {
  if (!env.DB || !Number.isInteger(id) || id <= 0) return json({ error: 'not_found' }, 404);
  const article = await env.DB.prepare(
    "SELECT id FROM articles WHERE id = ? AND status = 'published'"
  ).bind(id).first().catch(() => null);
  if (!article) return json({ error: 'not_found' }, 404);
  await ensureViewTables(env);
  const ip = request.headers.get('CF-Connecting-IP') || '';
  const ua = request.headers.get('User-Agent') || '';
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ip + '|' + ua));
  const viewerHash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const now = Date.now();
  const prev = await env.DB.prepare(
    'SELECT last_at FROM article_view_dedup WHERE article_id = ? AND viewer_hash = ?'
  ).bind(id, viewerHash).first().catch(() => null);
  if (prev && now - prev.last_at < VIEW_DEDUP_MS) {
    const row = await env.DB.prepare('SELECT count FROM article_views WHERE article_id = ?').bind(id).first().catch(() => null);
    return json({ ok: true, counted: false, count: row?.count || 0 });
  }
  await env.DB.prepare(
    `INSERT INTO article_view_dedup (article_id, viewer_hash, last_at) VALUES (?, ?, ?)
     ON CONFLICT(article_id, viewer_hash) DO UPDATE SET last_at = excluded.last_at`
  ).bind(id, viewerHash, now).run();
  await env.DB.prepare(
    `INSERT INTO article_views (article_id, count, updated_at) VALUES (?, 1, ?)
     ON CONFLICT(article_id) DO UPDATE SET count = count + 1, updated_at = excluded.updated_at`
  ).bind(id, new Date(now).toISOString()).run();
  // 日別集計（JSTの日付で数える、管理画面の推移グラフ用）
  const jstDay = new Date(now + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
  await env.DB.prepare(
    `INSERT INTO article_view_daily (day, count) VALUES (?, 1)
     ON CONFLICT(day) DO UPDATE SET count = count + 1`
  ).bind(jstDay).run().catch(() => {});
  // 古い重複抑制レコードを掃除（個人情報はハッシュのみだが溜めない）
  await env.DB.prepare('DELETE FROM article_view_dedup WHERE last_at < ?')
    .bind(now - VIEW_DEDUP_MS * 48).run().catch(() => {});
  const row = await env.DB.prepare('SELECT count FROM article_views WHERE article_id = ?').bind(id).first().catch(() => null);
  return json({ ok: true, counted: true, count: row?.count || 1 });
}
