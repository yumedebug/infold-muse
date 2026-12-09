// worker/src/automation.js
var CRON_START_MINUTES = 8 * 60;
var RETRY_INTERVAL_MINUTES = 30;
var MAX_ATTEMPTS = 6;
var GEMINI_MODEL = "gemini-flash-latest";
var RSS_SOURCES2 = [
  { name: "Google News", url: "https://news.google.com/rss?hl=ja&gl=JP&ceid=JP:ja&topic=tc" },
  { name: "GIZMODO", url: "https://www.gizmodo.jp/index.xml" },
  { name: "GIGAZINE", url: "https://gigazine.net/news/rss_2.0/" }
];
var getModel = /* @__PURE__ */ __name((env) => env.GEMINI_MODEL || GEMINI_MODEL, "getModel");
var CATEGORY_ALIASES2 = {
  it: "it",
  IT: "it",
  "it\u30FB\u30C6\u30AF\u30CE\u30ED\u30B8\u30FC": "it",
  technology: "it",
  tech: "it",
  ai: "ai",
  AI: "ai",
  "\u4EBA\u5DE5\u77E5\u80FD": "ai",
  windows: "windows",
  Windows: "windows",
  android: "android",
  Android: "android",
  apple: "apple",
  Apple: "apple",
  iOS: "apple",
  macOS: "apple",
  iphone: "apple",
  mac: "apple",
  web: "web",
  Web: "web",
  "\u30A6\u30A7\u30D6": "web",
  programming: "programming",
  Programming: "programming",
  "\u30D7\u30ED\u30B0\u30E9\u30DF\u30F3\u30B0": "programming",
  developer: "programming",
  other: "other",
  \u305D\u306E\u4ED6: "other",
  Other: "other"
};
var CATEGORY_COLORS = {
  it: "#2563eb",
  ai: "#7c3aed",
  windows: "#0284c7",
  android: "#16a34a",
  apple: "#64748b",
  web: "#db2777",
  programming: "#ea580c",
  other: "#475569"
};
async function handleScheduled(env) {
  await importItfis(env);
  const now = jstNow();
  const today = jstDateStr(now);
  const enabled = await getSetting2(env, "automation_enabled") !== "0";
  if (!enabled) return { ok: false, reason: "automation disabled" };
  const row = await env.DB.prepare("SELECT * FROM automation_state WHERE date = ?").bind(today).first();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  if (!row) {
    if (nowMin < CRON_START_MINUTES) return { ok: false, reason: "before 08:00" };
    const res = await env.DB.prepare(
      `INSERT OR IGNORE INTO automation_state
         (date, status, last_attempt_at, next_retry_at, attempt_count, created_at, updated_at)
       VALUES (?, 'running', ?, ?, 1, ?, ?)`
    ).bind(today, nowISO(), new Date(Date.now() + RETRY_INTERVAL_MINUTES * 6e4).toISOString(), nowISO(), nowISO()).run();
    if (res.meta.changes === 0) return { ok: false, reason: "already claimed" };
    return runPipeline(env, today, 1);
  }
  if (row.status === "success" || row.status === "failed") {
    return { ok: false, reason: `already ${row.status} today` };
  }
  if (row.status === "retrying" || row.status === "running") {
    const cutoff = new Date(Date.now() - (RETRY_INTERVAL_MINUTES - 5) * 6e4).toISOString();
    const claim = await env.DB.prepare(
      `UPDATE automation_state
       SET status = 'running', last_attempt_at = ?, attempt_count = attempt_count + 1, updated_at = ?
       WHERE date = ? AND status = 'retrying' AND datetime(last_attempt_at) <= datetime(?)`
    ).bind(nowISO(), nowISO(), today, cutoff).run();
    if (claim.meta.changes === 0) return { ok: false, reason: "not claimable yet" };
    return runPipeline(env, today, row.attempt_count + 1);
  }
  return { ok: false, reason: `unknown status: ${row.status}` };
}
__name(handleScheduled, "handleScheduled");
async function runAutomationNow(env) {
  const today = jstDateStr();
  const row = await env.DB.prepare("SELECT * FROM automation_state WHERE date = ?").bind(today).first();
  if (row && row.status === "success") {
    return { ok: false, code: "already_done", error: null };
  }
  if (row && (row.status === "running" || row.status === "retrying")) {
    if (row.status === "retrying") {
      const claim = await env.DB.prepare(
        `UPDATE automation_state
         SET status = 'running', last_attempt_at = ?, attempt_count = attempt_count + 1, updated_at = ?
         WHERE date = ? AND status = 'retrying'`
      ).bind(nowISO(), nowISO(), today).run();
      if (claim.meta.changes === 1) {
        return runPipeline(env, today, row.attempt_count + 1);
      }
    }
    return { ok: false, code: "in_progress", error: null };
  }
  const res = await env.DB.prepare(
    `INSERT OR IGNORE INTO automation_state
       (date, status, last_attempt_at, next_retry_at, attempt_count, created_at, updated_at)
     VALUES (?, 'running', ?, ?, 1, ?, ?)`
  ).bind(today, nowISO(), new Date(Date.now() + RETRY_INTERVAL_MINUTES * 6e4).toISOString(), nowISO(), nowISO()).run();
  if (res.meta.changes === 0) {
    return { ok: false, code: "already_done", error: null };
  }
  return runPipeline(env, today, 1);
}
__name(runAutomationNow, "runAutomationNow");
async function runPipeline(env, today, attemptCount) {
  try {
    const result = await isOpenRouterConfigured(env) ? await generateDailyArticle(env) : { articleId: await generateArticle(env) };
    const articleId = result.articleId;
    await env.DB.prepare(
      `UPDATE automation_state SET status = 'success', article_id = ?, error = NULL, updated_at = ? WHERE date = ?`
    ).bind(articleId, nowISO(), today).run();
    return { ok: true, articleId };
  } catch (err) {
    const message = String(err && err.message || err).slice(0, 500);
    const nextRetry = new Date(Date.now() + RETRY_INTERVAL_MINUTES * 6e4).toISOString();
    if (attemptCount >= MAX_ATTEMPTS) {
      await env.DB.prepare(
        `UPDATE automation_state SET status = 'failed', error = ?, next_retry_at = ?, updated_at = ? WHERE date = ?`
      ).bind(message, nextRetry, nowISO(), today).run();
    } else {
      await env.DB.prepare(
        `UPDATE automation_state SET status = 'retrying', error = ?, next_retry_at = ?, updated_at = ? WHERE date = ?`
      ).bind(message, nextRetry, nowISO(), today).run();
    }
    return { ok: false, code: "failed", error: message };
  }
}
__name(runPipeline, "runPipeline");
async function generateArticle(env) {
  const newsItems = await fetchNews();
  if (!newsItems.length) throw new Error("All RSS sources returned no items");
  const existing = await env.DB.prepare(
    `SELECT source_url, title FROM articles
     WHERE is_automated = 1 AND source_url IS NOT NULL AND source_url != ''`
  ).all();
  const existingUrls = new Set((existing.results || []).map((r) => r.source_url));
  const existingTitles = (existing.results || []).map((r) => normalizeTitle(r.title));
  let candidate = null;
  for (const item of newsItems) {
    const nt = normalizeTitle(item.title);
    if (existingUrls.has(item.link)) continue;
    if (existingTitles.some((t) => t === nt || t.includes(nt) || nt.includes(t))) continue;
    if (!isTechnologyNews(item.title, "")) continue;
    candidate = item;
    break;
  }
  if (!candidate) throw new Error("No unique IT/gadget news candidate found (duplicate or topic filter)");
  const generated = await generateWithGemini(env, candidate);
  const category = CATEGORY_ALIASES2[String(generated.category || "").trim()] || "other";
  const thumbnail = await createThumbnail(env, generated.title, category, candidate.source);
  const publishedAt = nowISO();
  const res = await env.DB.prepare(
    `INSERT INTO articles
       (title, description, content, thumbnail, category, status, featured,
        source_url, source_name, published_at, is_automated, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'published', 1, ?, ?, ?, 1, ?, ?)`
    // AI自動投稿はおすすめ(★)にする
  ).bind(
    String(generated.title || "").slice(0, 200),
    String(generated.description || "").slice(0, 600),
    String(generated.content || ""),
    thumbnail,
    category,
    candidate.link,
    String(candidate.source || "").slice(0, 120),
    publishedAt,
    publishedAt,
    publishedAt
  ).run();
  return Number(res.meta.last_row_id);
}
__name(generateArticle, "generateArticle");
async function fetchNews() {
  let lastErr = null;
  for (const src of RSS_SOURCES2) {
    try {
      const resp = await fetch(src.url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
          Accept: "application/rss+xml, application/xml, text/xml, */*"
        }
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const xml = await resp.text();
      if (!xml.includes("<item>")) throw new Error("no <item> entries");
      const items = parseRSS(xml);
      if (!items.length) throw new Error("0 items after parse");
      for (const item of items) {
        if (!item.source) item.source = src.name;
      }
      return items.slice(0, 15);
    } catch (err) {
      lastErr = err;
      console.log(`[automation] RSS source ${src.name} failed: ${err.message}`);
    }
  }
  throw new Error(`All RSS sources failed: ${lastErr ? lastErr.message : "unknown error"}`);
}
__name(fetchNews, "fetchNews");
function parseRSS(xml) {
  const items = [];
  const itemRe = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = itemRe.exec(xml)) !== null) {
    const body = m[1];
    const title = stripTags2(extractTag2(body, "title"));
    const link = extractTag2(body, "link").trim();
    const pubDate = extractTag2(body, "pubDate").trim();
    const desc = extractTag2(body, "description");
    const sourceMatch = desc.match(/<font[^>]*color="#6f6f6f"[^>]*>([\s\S]*?)<\/font>/i);
    const source = stripTags2(sourceMatch ? sourceMatch[1] : "") || (String(title).includes(" - ") ? String(title).split(" - ").pop() : "") || "";
    if (!title || !link || !/^https?:/.test(link)) continue;
    items.push({
      title,
      link,
      pubDate,
      description: stripTags2(desc).slice(0, 500),
      source
    });
  }
  return items;
}
__name(parseRSS, "parseRSS");
function extractTag2(body, tag) {
  const m = body.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
  return m ? m[1] : "";
}
__name(extractTag2, "extractTag");
function stripTags2(s) {
  return String(s || "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCharCode(parseInt(h, 16))).replace(/\s+/g, " ").trim();
}
__name(stripTags2, "stripTags");
function normalizeTitle(s) {
  return String(s || "").toLowerCase().replace(/[\s\u3000「」『』()（）[\].,:;!?、。・-]+/g, "");
}
__name(normalizeTitle, "normalizeTitle");
var ITFIS_FEED = "https://itfis.net/feed";
var ITFIS_API = "https://itfis.net/wp-json/wp/v2/posts";
var ITFIS_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
var ITFIS_FEED_PAGES = 2;
var MAX_IMPORT_PER_RUN = 25;
async function importItfis(env) {
  const rss = await importItfisRss(env);
  if (rss.ok) return rss;
  console.log(`[automation] ITFIS RSS failed (${rss.error || "unknown"}), trying WP REST`);
  return importItfisRest(env);
}
__name(importItfis, "importItfis");
function rssField(block, tag) {
  const m = String(block).match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
  if (!m) return "";
  return m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").trim();
}
__name(rssField, "rssField");
function extractFeedImage(html) {
  const direct = extractFirstImage2(html);
  if (direct) return direct;
  const m = String(html || "").match(/(?:data-src|data-lazy-src|data-original)=["'](https?:\/\/[^"']+)["']/i);
  return m ? m[1] : "";
}
__name(extractFeedImage, "extractFeedImage");
async function fetchOgImage(url) {
  try {
    const resp = await fetch(url, {
      headers: { "User-Agent": ITFIS_UA, Accept: "text/html" },
      signal: AbortSignal.timeout(8e3)
    });
    if (!resp.ok) return "";
    const html = await resp.text();
    const m = html.match(/<meta[^>]+(?:property|name)=["']og:image["'][^>]+content=["']([^"']+)["']/i) || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']og:image["']/i);
    return m && /^https?:\/\//i.test(m[1]) ? m[1] : "";
  } catch {
    return "";
  }
}
__name(fetchOgImage, "fetchOgImage");
async function itfisExistingKeys(env) {
  const existing = await env.DB.prepare(
    `SELECT source_url, title FROM articles
     WHERE is_automated = 1 AND source_url IS NOT NULL AND source_url != ''`
  ).all();
  return {
    existingUrls: new Set((existing.results || []).map((r) => r.source_url)),
    existingTitles: (existing.results || []).map((r) => normalizeTitle(r.title))
  };
}
__name(itfisExistingKeys, "itfisExistingKeys");
async function saveItfisArticle(env, keys, { link, title, rawHtml, publishedAt, imageHint, categories }) {
  const nt = normalizeTitle(title);
  if (keys.existingUrls.has(link)) return false;
  if (keys.existingTitles.some((t) => t === nt || t.includes(nt) || nt.includes(t))) return false;
  if (!isTechnologyNews(title, categories)) return false;
  const content = htmlToContent(rawHtml);
  if (!content) return false;
  const description = String(content.split("\n\n")[0] || content).replace(/^#{1,6}\s+|^-\s+/gm, "").trim().slice(0, 200);
  const category = detectCategory(title) || detectCategory(title + " " + content) || "it";
  let thumb = imageHint && /^https?:\/\//i.test(imageHint) ? imageHint : "";
  if (!thumb) thumb = extractFeedImage(rawHtml);
  if (!thumb) thumb = await fetchOgImage(link);
  if (!thumb) thumb = await createThumbnail(env, title, category, "ITFIS");
  await env.DB.prepare(
    `INSERT INTO articles
       (title, description, content, thumbnail, category, status, featured,
        source_url, source_name, published_at, is_automated, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'published', 0, ?, ?, ?, 1, ?, ?)`
  ).bind(
    title.slice(0, 200),
    String(description || ""),
    content,
    thumb,
    category,
    link,
    "ITFIS",
    publishedAt,
    publishedAt,
    publishedAt
  ).run();
  keys.existingUrls.add(link);
  keys.existingTitles.push(nt);
  return true;
}
__name(saveItfisArticle, "saveItfisArticle");
async function importItfisRss(env) {
  try {
    const keys = await itfisExistingKeys(env);
    let imported = 0;
    let seen = 0;
    for (let page = 1; page <= ITFIS_FEED_PAGES; page += 1) {
      if (imported >= MAX_IMPORT_PER_RUN) break;
      const feedUrl = page === 1 ? ITFIS_FEED : `${ITFIS_FEED}?paged=${page}`;
      const resp = await fetch(feedUrl, {
        headers: { "User-Agent": ITFIS_UA, Accept: "application/rss+xml, application/xml, text/xml" },
        signal: AbortSignal.timeout(2e4)
      });
      if (!resp.ok) throw new Error(`feed HTTP ${resp.status}`);
      const xml = await resp.text();
      const items = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || [];
      if (!items.length) break;
      seen += items.length;
      for (const item of items) {
        if (imported >= MAX_IMPORT_PER_RUN) break;
        const link = rssField(item, "link");
        const title = decodeEntities(stripTags2(rssField(item, "title"))).trim();
        if (!link || !title) continue;
        const rawHtml = rssField(item, "content:encoded") || rssField(item, "description");
        if (!rawHtml) continue;
        const categories = rssCategories(item);
        const date = new Date(rssField(item, "pubDate"));
        const publishedAt = Number.isNaN(date.getTime()) ? nowISO() : date.toISOString();
        if (await saveItfisArticle(env, keys, { link, title, rawHtml, publishedAt, categories })) imported += 1;
      }
    }
    return { ok: true, via: "rss", imported, seen };
  } catch (err) {
    const error = String(err && err.message || err).slice(0, 300);
    console.log(`[automation] ITFIS RSS import failed: ${error}`);
    return { ok: false, error };
  }
}
__name(importItfisRss, "importItfisRss");
async function importItfisRest(env) {
  try {
    const existing = await env.DB.prepare(
      `SELECT source_url, title FROM articles
       WHERE is_automated = 1 AND source_url IS NOT NULL AND source_url != ''`
    ).all();
    const existingUrls = new Set((existing.results || []).map((r) => r.source_url));
    const existingTitles = (existing.results || []).map((r) => normalizeTitle(r.title));
    let imported = 0;
    let page = 1;
    let totalPages = 1;
    let seen = 0;
    do {
      const resp = await fetch(`${ITFIS_API}?per_page=100&page=${page}&_embed=1`, {
        headers: { "User-Agent": ITFIS_UA, Accept: "application/json" },
        signal: AbortSignal.timeout(2e4)
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const totalHdr = resp.headers.get("x-wp-totalpages");
      if (totalHdr) totalPages = Math.max(1, Number(totalHdr) || 1);
      const posts = await resp.json();
      if (!Array.isArray(posts) || !posts.length) break;
      seen += posts.length;
      for (const post of posts) {
        if (imported >= MAX_IMPORT_PER_RUN) break;
        const link = String(post && post.link || "").trim();
        const rawTitle = stripTags2(post && post.title && post.title.rendered || "");
        const title = decodeEntities(rawTitle).trim();
        if (!link || !title) continue;
        const nt = normalizeTitle(title);
        if (existingUrls.has(link)) continue;
        if (existingTitles.some((t) => t === nt || t.includes(nt) || nt.includes(t))) continue;
        if (!isTechnologyNews(title, "")) continue;
        const content = htmlToContent(post && post.content && post.content.rendered || "");
        if (!content) continue;
        const description = String(content.split("\n\n")[0] || content).replace(/^#{1,6}\s+|^-\s+/gm, "").trim().slice(0, 200);
        const category = detectCategory(title) || detectCategory(title + " " + content) || "it";
        let thumb = "";
        const featuredMedia = post && post._embedded && post._embedded["wp:featuredmedia"];
        const featuredUrl = featuredMedia && featuredMedia[0] && featuredMedia[0].source_url;
        if (featuredUrl && /^https?:\/\//i.test(featuredUrl)) {
          thumb = featuredUrl;
        } else if (post.jetpack_featured_media_url && /^https?:\/\//i.test(post.jetpack_featured_media_url)) {
          thumb = post.jetpack_featured_media_url;
        } else {
          const img = extractFirstImage2(post && post.content && post.content.rendered || "");
          thumb = img && /^https?:\/\//i.test(img) ? img : await createThumbnail(env, title, category, "ITFIS");
        }
        const publishedAt = post.date && new Date(post.date).toISOString() || nowISO();
        await env.DB.prepare(
          `INSERT INTO articles
             (title, description, content, thumbnail, category, status, featured,
              source_url, source_name, published_at, is_automated, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'published', 0, ?, ?, ?, 1, ?, ?)`
        ).bind(
          title.slice(0, 200),
          String(description || ""),
          content,
          thumb,
          category,
          link,
          "ITFIS",
          publishedAt,
          publishedAt,
          publishedAt
        ).run();
        existingUrls.add(link);
        existingTitles.push(nt);
        imported += 1;
      }
      page += 1;
      if (imported >= MAX_IMPORT_PER_RUN) break;
    } while (page <= totalPages);
    return { ok: true, imported, seen };
  } catch (err) {
    console.log(`[automation] ITFIS import failed: ${String(err && err.message || err).slice(0, 300)}`);
    return { ok: false, error: String(err && err.message || err).slice(0, 500) };
  }
}
__name(importItfisRest, "importItfisRest");
function decodeEntities(s) {
  return String(s || "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCharCode(parseInt(h, 16)));
}
__name(decodeEntities, "decodeEntities");
function extractFirstImage2(html) {
  const m = String(html || "").match(/<img[^>]+src=["']([^"']+)["']/i);
  if (!m) return "";
  const u = m[1];
  return /^https?:\/\//i.test(u) ? u : "";
}
__name(extractFirstImage2, "extractFirstImage");
function htmlToContent(html) {
  let s = String(html || "");
  s = s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<iframe[\s\S]*?<\/iframe>/gi, " ").replace(/<(figure|figcaption|aside|nav|form|button|video|audio)[^>]*>[\s\S]*?<\/\1>/gi, " ").replace(/<img[^>]*>/gi, " ");
  s = s.replace(/<h([1-3])[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, _lv, inner) => "## " + stripTags2(inner) + "\n\n");
  s = s.replace(/<h([4-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, _lv, inner) => "### " + stripTags2(inner) + "\n\n");
  s = s.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_m, inner) => "- " + stripTags2(inner) + "\n");
  s = s.replace(/<\/(p|div|section|article|blockquote|ul|ol|table|tr)>/gi, "\n\n");
  s = s.replace(/<(p|div|section|article|blockquote|ul|ol|tr)[^>]*>/gi, "\n\n");
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n))).replace(/[ \t]+/g, " ").replace(/\n[ \t]+/g, "\n").replace(/\n{3,}/g, "\n\n").split("\n").filter((l) => !/^image:/i.test(l.trim())).join("\n").trim();
  return s;
}
__name(htmlToContent, "htmlToContent");
var NON_TECH_CATEGORY_WORDS = [
  "\u30B0\u30EB\u30E1",
  "\u30D5\u30FC\u30C9",
  "\u98DF\u54C1",
  "\u6599\u7406",
  "\u30EC\u30B7\u30D4",
  "\u8A66\u98DF",
  "\u98DF\u3079\u7269",
  "\u98F2\u307F\u7269",
  "\u30B9\u30A4\u30FC\u30C4",
  "\u81EA\u6CBB\u4F53",
  "\u884C\u653F",
  "\u653F\u6CBB",
  "\u9078\u6319",
  "\u30B9\u30DD\u30FC\u30C4",
  "\u82B8\u80FD",
  "\u30A8\u30F3\u30BF\u30E1",
  "\u30A8\u30F3\u30BF\u30FC\u30C6\u30A4\u30F3\u30E1\u30F3\u30C8",
  "\u6620\u753B",
  "\u30C9\u30E9\u30DE",
  "\u97F3\u697D",
  "\u65C5\u884C",
  "\u89B3\u5149",
  "\u5065\u5EB7",
  "\u533B\u7642",
  "\u7F8E\u5BB9",
  "\u30D5\u30A1\u30C3\u30B7\u30E7\u30F3",
  "\u66AE\u3089\u3057",
  "\u30E9\u30A4\u30D5\u30B9\u30BF\u30A4\u30EB",
  "\u5B50\u80B2\u3066",
  "\u6559\u80B2",
  "\u7687\u5BA4",
  "\u4E8B\u4EF6",
  "\u4E8B\u6545"
];
var TECH_CATEGORY_WORDS = [
  "\u4EBA\u5DE5\u77E5\u80FD",
  "\u751F\u6210ai",
  "\u30BB\u30AD\u30E5\u30EA\u30C6\u30A3",
  "\u30B5\u30A4\u30D0\u30FC",
  "\u958B\u767A",
  "\u30D7\u30ED\u30B0\u30E9\u30DF\u30F3\u30B0",
  "\u30BD\u30D5\u30C8\u30A6\u30A7\u30A2",
  "\u30CF\u30FC\u30C9\u30A6\u30A7\u30A2",
  "\u30AF\u30E9\u30A6\u30C9",
  "\u30C7\u30FC\u30BF\u30BB\u30F3\u30BF\u30FC",
  "\u30B5\u30FC\u30D0\u30FC",
  "\u534A\u5C0E\u4F53",
  "\u30C1\u30C3\u30D7",
  "gpu",
  "cpu",
  "\u30E2\u30D0\u30A4\u30EB",
  "\u30B9\u30DE\u30FC\u30C8\u30D5\u30A9\u30F3",
  "\u30B9\u30DE\u30DB",
  "\u30BF\u30D6\u30EC\u30C3\u30C8",
  "\u30D1\u30BD\u30B3\u30F3",
  "windows",
  "android",
  "ios",
  "apple",
  "google",
  "microsoft",
  "meta",
  "openai",
  "anthropic",
  "nvidia",
  "intel",
  "amd",
  "\u5B87\u5B99",
  "\u885B\u661F",
  "\u30ED\u30B1\u30C3\u30C8",
  "\u30ED\u30DC\u30C3\u30C8",
  "\u901A\u4FE1",
  "\u30CD\u30C3\u30C8\u30EF\u30FC\u30AF",
  "web",
  "\u30AA\u30FC\u30D7\u30F3\u30BD\u30FC\u30B9",
  "\u30AC\u30B8\u30A7\u30C3\u30C8",
  "\u30C7\u30B8\u30BF\u30EB",
  "\u30C6\u30AF\u30CE\u30ED\u30B8\u30FC",
  "\u30C6\u30C3\u30AF",
  "\u79D1\u5B66",
  "\u91CF\u5B50",
  "\u81EA\u52D5\u904B\u8EE2",
  "iot",
  "\u30D6\u30ED\u30C3\u30AF\u30C1\u30A7\u30FC\u30F3",
  "\u6697\u53F7",
  "\u30C9\u30ED\u30FC\u30F3",
  "\u30E1\u30BF\u30D0\u30FC\u30B9"
];
function categoryLooksTech(text) {
  const s = String(text || "").toLowerCase();
  if (!s) return false;
  if (TECH_CATEGORY_WORDS.some((w) => s.includes(w))) return true;
  return /(^|[^a-z])(ai|it|pc|ev|vr|ar|iot|5g|6g)([^a-z]|$)/.test(s);
}
__name(categoryLooksTech, "categoryLooksTech");
function isTechnologyNews(title, categories) {
  const catText = Array.isArray(categories) ? categories.join(" ") : String(categories || "");
  const s = (String(title || "") + " " + catText).toLowerCase();
  if (NON_TECH_CATEGORY_WORDS.some((w) => s.includes(w))) return false;
  if (detectCategory(title)) return true;
  return categoryLooksTech(catText) || categoryLooksTech(title);
}
__name(isTechnologyNews, "isTechnologyNews");
function rssCategories(block) {
  const out = [];
  const re = /<category(?:[^>]*)>([\s\S]*?)<\/category>/gi;
  let m;
  while ((m = re.exec(String(block))) !== null) {
    const value = decodeEntities(stripTags2(m[1])).trim();
    if (value) out.push(value);
  }
  return out;
}
__name(rssCategories, "rssCategories");
function detectCategory(text) {
  const s = String(text || "").toLowerCase();
  const has = /* @__PURE__ */ __name((...words) => words.some((w) => s.includes(w)), "has");
  if (has("windows", "\u30DE\u30A4\u30AF\u30ED\u30BD\u30D5\u30C8", "microsoft", "copilot")) return "windows";
  if (has("iphone", "ios", "apple", "\u30A2\u30C3\u30D7\u30EB", "mac", "macbook", "ipad", "vision pro", "watchos", "airpods")) return "apple";
  if (has("android", "\u30B5\u30E0\u30B9\u30F3", "samsung", "galaxy", "\u30B9\u30DE\u30DB", "pixel", "huawei", "oppo", "xiaomi", "\u6298\u308A\u305F\u305F\u307F", "\u30BF\u30D6\u30EC\u30C3\u30C8")) return "android";
  if (/\bai\b/.test(s) || has("\u4EBA\u5DE5\u77E5\u80FD", "chatgpt", "gpt", "gemini", "openai", "claude", "anthropic", "grok", "fable", "sakana", "\u6A5F\u68B0\u5B66\u7FD2", "\u751F\u6210ai", "llm", "deepseek", "llama", "mistral", "midjourney", "stable diffusion")) return "ai";
  if (has("\u30D7\u30ED\u30B0\u30E9\u30DF\u30F3\u30B0", "programming", "\u30B3\u30FC\u30C9", "developer", "\u958B\u767A\u8005", "github", "python", "javascript", "typescript", "rust", "java", "docker", "kubernetes")) return "programming";
  if (has("web", "\u30A6\u30A7\u30D6", "\u30D6\u30E9\u30A6\u30B6", "chrome", "firefox", "edge", "safari", "\u30B5\u30A4\u30C8", "\u30C9\u30E1\u30A4\u30F3")) return "web";
  if (has("\u30C6\u30AF\u30CE\u30ED\u30B8\u30FC", "\u534A\u5C0E\u4F53", "\u30C1\u30C3\u30D7", "nvidia", "intel", "amd", "gpu", "\u30AF\u30E9\u30A6\u30C9", "cloud", "\u30C7\u30FC\u30BF\u30BB\u30F3\u30BF\u30FC", "\u30B5\u30FC\u30D0\u30FC", "5g", "6g", "sns", "twitter", "meta", "facebook", "instagram", "youtube", "google", "amazon", "nasa", "\u30ED\u30B1\u30C3\u30C8", "\u885B\u661F", "kioxia", "micron", "tsmc")) return "it";
  return "";
}
__name(detectCategory, "detectCategory");
async function generateWithGemini(env, item) {
  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("GEMINI_API_KEY is not configured on this Worker");
  const model = getModel(env);
  const resp = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: buildPrompt2(item) }] }],
        generationConfig: {
          temperature: 0.7,
          maxOutputTokens: 8192,
          responseMimeType: "application/json"
        }
      })
    }
  );
  if (!resp.ok) {
    const text2 = await resp.text().catch(() => "");
    throw new Error(`Gemini API failed: HTTP ${resp.status} ${text2.slice(0, 300)}`);
  }
  const data = await resp.json();
  const text = (data?.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("").trim();
  if (!text) throw new Error("Gemini API returned an empty response");
  const cleaned = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const first = cleaned.indexOf("{");
    const last = cleaned.lastIndexOf("}");
    if (first === -1 || last === -1 || last <= first) throw new Error("Gemini returned invalid JSON");
    parsed = JSON.parse(cleaned.slice(first, last + 1));
  }
  const title = String(parsed.title || item.title).slice(0, 200);
  const description = String(parsed.description || item.description || "").slice(0, 600);
  const content = String(parsed.content || "").trim();
  if (!content) throw new Error("Gemini returned empty article content");
  return { title, description, content, category: String(parsed.category || "other") };
}
__name(generateWithGemini, "generateWithGemini");
function buildPrompt2(item) {
  return `\u3042\u306A\u305F\u306F\u30CB\u30E5\u30FC\u30B9\u8A18\u4E8B\u30E9\u30A4\u30BF\u30FC\u3067\u3059\u3002\u4EE5\u4E0B\u306B\u793A\u3059Google News\u306E\u30CB\u30E5\u30FC\u30B9\u60C5\u5831\u306E\u307F\u3092\u4E8B\u5B9F\u306E\u51FA\u5178\u3068\u3057\u3066\u3001\u65E5\u672C\u8A9E\u306E\u30CB\u30E5\u30FC\u30B9\u8A18\u4E8B\u30921\u672C\u4F5C\u6210\u3057\u3066\u304F\u3060\u3055\u3044\u3002

\u3010\u53B3\u5B88\u30EB\u30FC\u30EB\u3011
- \u30C6\u30FC\u30DE\u306FIT\u30FB\u30C6\u30AF\u30CE\u30ED\u30B8\u30FC\u30FB\u30AC\u30B8\u30A7\u30C3\u30C8\u95A2\u9023\u306E\u30CB\u30E5\u30FC\u30B9\u306E\u307F\u3092\u6271\u3046
- \u30CB\u30E5\u30FC\u30B9\u60C5\u5831\u306B\u542B\u307E\u308C\u308B\u4E8B\u5B9F\u3060\u3051\u3092\u4F7F\u3046\u3002\u65B0\u3057\u3044\u60C5\u5831\u30FB\u6570\u5B57\u30FB\u56FA\u6709\u540D\u8A5E\u3092\u52DD\u624B\u306B\u8FFD\u52A0\u30FB\u63A8\u6E2C\u3057\u306A\u3044
- \u5143\u30CB\u30E5\u30FC\u30B9\u306E\u6587\u7AE0\u3092\u5927\u91CF\u306B\u30B3\u30D4\u30FC\u3057\u306A\u3044\u3002\u60C5\u5831\u3092\u6574\u7406\u30FB\u8981\u7D04\u3057\u3001\u72EC\u81EA\u306E\u6587\u7AE0\u3068\u3057\u3066\u66F8\u304D\u76F4\u3059
- \u30BF\u30A4\u30C8\u30EB\u306F30\u5B57\u4EE5\u5185\u306E\u7C21\u6F54\u306A\u898B\u51FA\u3057
- \u6982\u8981\uFF08description\uFF09\u306F80\u301C150\u5B57\u306E\u8981\u7D04
- \u672C\u6587\uFF08content\uFF09\u306F400\u301C700\u5B57\u7A0B\u5EA6\u30013\u301C5\u6BB5\u843D\u3002\u6BB5\u843D\u306F\u7A7A\u884C\u3067\u533A\u5207\u308A\u3001\u5FC5\u8981\u306A\u3089\u6BB5\u843D\u5192\u982D\u306B\u300C## \u300D\u3092\u4ED8\u3051\u3066\u5C0F\u898B\u51FA\u3057\u306B\u3059\u308B
- \u30AB\u30C6\u30B4\u30EA\u306F\u6B21\u306E\u3044\u305A\u308C\u304B\u304B\u30891\u3064\u3060\u3051\u9078\u3076: IT / AI / Windows / Android / Apple / Web / Programming / \u305D\u306E\u4ED6
- \u51FA\u529B\u306FJSON\u30AA\u30D6\u30B8\u30A7\u30AF\u30C8\u306E\u307F\uFF08\u30DE\u30FC\u30AF\u30C0\u30A6\u30F3\u306E\u30B3\u30FC\u30C9\u30D6\u30ED\u30C3\u30AF\u3084\u6CE8\u91C8\u3092\u4ED8\u3051\u306A\u3044\uFF09

\u3010\u30CB\u30E5\u30FC\u30B9\u60C5\u5831\u3011
\u30BF\u30A4\u30C8\u30EB: ${item.title}
\u30BD\u30FC\u30B9: ${item.source}
\u516C\u958B\u65E5\u6642: ${item.pubDate}
\u6982\u8981: ${item.description}
URL: ${item.link}

\u3010\u51FA\u529BJSON\u5F62\u5F0F\u3011
{"title":"...","description":"...","content":"...","category":"..."}`;
}
__name(buildPrompt2, "buildPrompt");
async function createThumbnail(env, title, category, sourceName) {
  const svg = buildThumbSvg(title, category, sourceName);
  if (env.IMAGES) {
    const key = `thumbs/${jstDateStr()}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.svg`;
    await env.IMAGES.put(key, svg, {
      httpMetadata: { contentType: "image/svg+xml", cacheControl: "public, max-age=31536000, immutable" }
    });
    return `/api/images/${key}`;
  }
  const bytes = new TextEncoder().encode(svg);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  const b642 = btoa(binary);
  return `data:image/svg+xml;base64,${b642}`;
}
__name(createThumbnail, "createThumbnail");
function buildThumbSvg(title, category, sourceName) {
  const color = CATEGORY_COLORS[category] || "#475569";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${color}"/>
      <stop offset="1" stop-color="#0f1420"/>
    </linearGradient>
  </defs>
  <rect width="1200" height="630" fill="url(#bg)"/>
  <circle cx="1050" cy="80" r="220" fill="#ffffff" opacity="0.06"/>
  <circle cx="140" cy="560" r="170" fill="#ffffff" opacity="0.05"/>
  <text x="600" y="345" text-anchor="middle" font-family="'Segoe UI',sans-serif" font-size="130" font-weight="800" letter-spacing="26" fill="#ffffff" fill-opacity="0.92">INFOLD</text>
</svg>`;
}
__name(buildThumbSvg, "buildThumbSvg");
async function getAutomationStatus(env) {
  const today = jstDateStr();
  const state = await env.DB.prepare("SELECT * FROM automation_state WHERE date = ?").bind(today).first();
  const enabled = await getSetting2(env, "automation_enabled") !== "0";
  return {
    enabled,
    settings: {
      time: "08:00",
      timezone: "Asia/Tokyo",
      dailyCount: 1,
      cron: "0 * * * *",
      model: getModel(env)
    },
    today: state || null,
    todayDate: today
  };
}
__name(getAutomationStatus, "getAutomationStatus");
async function setAutomationEnabled(env, enabled) {
  await setSetting2(env, "automation_enabled", enabled ? "1" : "0");
}
__name(setAutomationEnabled, "setAutomationEnabled");
async function getSetting2(env, key, fallback = "") {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first();
  return row ? row.value : fallback;
}
__name(getSetting2, "getSetting");
async function setSetting2(env, key, value) {
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).bind(key, value, nowISO()).run();
}
__name(setSetting2, "setSetting");
