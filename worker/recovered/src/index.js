// worker/src/index.js
var MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
var ALLOWED_UPLOAD_TYPES = ["image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif"];
var index_default = {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    try {
      if (path.startsWith("/api")) {
        if (method === "GET" && path.startsWith("/api/images/")) {
          return serveImage(request, env, path.slice("/api/images/".length));
        }
        if (method === "GET" && path === "/api/articles") return listArticles(env, url);
        if (method === "GET" && /^\/api\/articles\/\d+$/.test(path)) return getArticle(env, path);
        if (method === "GET" && path === "/api/categories") return listCategories(env);
        if (method === "GET" && path === "/api/search") return searchArticles(env, url);
        if (method === "GET" && path === "/api/ogp") return fetchOgpPreview(url);
        if (method === "POST" && path === "/api/translate") return translateArticle(request, env);
        if (path === "/api/auth/register" || path === "/api/auth/login" || path === "/api/auth/logout" || path === "/api/auth/me" || path === "/api/points" || path === "/api/points/history" || path === "/api/points/ad-free" || /^\/api\/articles\/\d+\/complete$/.test(path)) {
          return handleReader(request, env, url, path, method);
        }
        if (method === "POST" && (path === "/api/push/register" || path === "/api/push/unregister")) {
          if (!csrfOk(request, env, url)) return json({ error: "csrf_rejected" }, 403);
          return path === "/api/push/register" ? registerPushDevice(request, env) : unregisterPushDevice(request, env);
        }
        if (path.startsWith("/api/admin")) return handleAdmin(request, env, url, path, method);
        return json({ error: "not_found" }, 404);
      }
      if (method === "GET" && (path === "/sw.js" || path === "/manifest.json" || path === "/.well-known/assetlinks.json")) {
        const pwaResp = await env.ASSETS.fetch(request);
        const pwaHeaders = new Headers(pwaResp.headers);
        pwaHeaders.set("Cache-Control", "no-cache, must-revalidate");
        if (path === "/.well-known/assetlinks.json") {
          pwaHeaders.set("Content-Type", "application/json");
        }
        return new Response(pwaResp.body, { status: pwaResp.status, headers: pwaHeaders });
      }
      if (method === "GET" && env.ASSETS) {
        const assetResp = await env.ASSETS.fetch(request);
        if (assetResp.status === 200) {
          if ((assetResp.headers.get("content-type") || "").includes("text/html")) {
            return htmlResponse(assetResp, env, url, path);
          }
          return assetResp;
        }
        const indexUrl = new URL("/", url);
        const fallback = await env.ASSETS.fetch(new Request(indexUrl.toString(), request));
        return htmlResponse(fallback, env, url, path);
      }
      return new Response("Not found", { status: 404 });
    } catch (err) {
      console.error("Unhandled error:", err);
      return json({ error: "server_error", message: String(err && err.message || err) }, 500);
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      handleScheduled(env).catch((err) => {
        console.error("Scheduled automation error:", err);
      })
    );
    ctx.waitUntil(
      handlePushNotifications(env).catch((err) => {
        console.error("Scheduled push error:", err);
      })
    );
  }
};
async function handleAdmin(request, env, url, path, method) {
  if (method === "POST" && path === "/api/admin/login") return login(request, env);
  if (method === "POST" && path === "/api/admin/logout") return logout(request, env);
  const { user, response } = await requireAdmin(env, request);
  if (response) return response;
  if (method === "POST" || method === "PUT" || method === "DELETE") {
    if (request.headers.get("X-Requested-With") !== "XMLHttpRequest") {
      return json({ error: "csrf_rejected" }, 403);
    }
    const origin = request.headers.get("Origin");
    if (origin) {
      try {
        const allowed = (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
        const host = new URL(origin).host;
        if (host !== url.host && !allowed.includes(host)) {
          return json({ error: "csrf_rejected" }, 403);
        }
      } catch {
        return json({ error: "csrf_rejected" }, 403);
      }
    }
  }
  if (method === "GET" && path === "/api/admin/me") return json({ user });
  if (method === "GET" && path === "/api/admin/stats") return adminStats(env);
  if (method === "GET" && path === "/api/admin/articles") return adminListArticles(env, url);
  if (method === "GET" && /^\/api\/admin\/articles\/\d+$/.test(path)) return adminGetArticle(env, path);
  if (method === "POST" && path === "/api/admin/articles") return adminCreateArticle(env, request);
  if (method === "PUT" && /^\/api\/admin\/articles\/\d+$/.test(path)) return adminUpdateArticle(env, request, path);
  if (method === "DELETE" && /^\/api\/admin\/articles\/\d+$/.test(path)) return adminDeleteArticle(env, path);
  if (method === "POST" && path === "/api/admin/upload") return adminUpload(env, request);
  if (method === "GET" && path === "/api/admin/automation") return json(await getAutomationStatus(env));
  if (method === "POST" && path === "/api/admin/automation/toggle") {
    const body = await readBodyJson(request);
    const enabled = !!body?.enabled;
    await setAutomationEnabled(env, enabled);
    return json({ ok: true, enabled });
  }
  if (method === "POST" && path === "/api/admin/automation/run") {
    const result = await runAutomationNow(env);
    if (result.ok) return json({ ok: true, articleId: result.articleId });
    return json({ ok: false, code: result.code, error: result.error }, 409);
  }
  if (method === "GET" && path === "/api/admin/ai/status") return json(await getOpenRouterStatus(env));
  if (method === "POST" && path === "/api/admin/ai/settings") {
    try {
      return json(await updateOpenRouterSettings(env, await readBodyJson(request)));
    } catch (err) {
      return json({ error: err.code || "invalid_request", message: err.message }, err.status || 400);
    }
  }
  if (method === "POST" && path === "/api/admin/ai/test") {
    const body = await readBodyJson(request);
    return json(await testOpenRouter(env, body?.model, body?.apiKey));
  }
  if (method === "GET" && path === "/api/admin/ai/news") {
    if (url.searchParams.get("refresh") === "1") {
      try {
        await syncNewsItems(env);
      } catch (err) {
        return json({ error: "sync_failed", message: String(err && err.message || err).slice(0, 300) }, 502);
      }
    }
    return json({ items: await listNewsItems(env, 50) });
  }
  if (method === "GET" && path === "/api/admin/ai/generations") {
    return json({ generations: await listGenerations(env, 50) });
  }
  if (method === "POST" && path === "/api/admin/ai/generate") {
    const body = await readBodyJson(request);
    const newsItemId = clampInt(body?.newsItemId, 1, 1e12, 0);
    if (!newsItemId) return json({ error: "news_item_required" }, 400);
    try {
      const result = await generateFromNewsItem(env, newsItemId, {
        force: !!body?.force,
        autoPublish: !!body?.autoPublish
      });
      return json(result, result.duplicate ? 200 : 201);
    } catch (err) {
      return json({
        error: err.code || "generation_failed",
        message: err.message || "AI generation failed",
        retryAfter: err.retryAfter || null
      }, err.status || 502);
    }
  }
  if (method === "POST" && path === "/api/admin/categories") return adminCreateCategory(env, request);
  if (method === "PUT" && /^\/api\/admin\/categories\/\d+$/.test(path)) return adminUpdateCategory(env, request, path);
  if (method === "DELETE" && /^\/api\/admin\/categories\/\d+$/.test(path)) return adminDeleteCategory(env, path);
  return json({ error: "not_found" }, 404);
}
__name(handleAdmin, "handleAdmin");
async function login(request, env) {
  const body = await readBodyJson(request);
  const email = String(body?.email || "").trim().toLowerCase();
  const password = String(body?.password || "");
  if (!email || !password) return json({ error: "invalid_request" }, 400);
  const user = await env.DB.prepare("SELECT * FROM users WHERE email = ?").bind(email).first();
  if (!user) return json({ error: "invalid_credentials" }, 401);
  const valid = await verifyPassword(password, user.password_hash);
  if (!valid) return json({ error: "invalid_credentials" }, 401);
  const token = await createSession(env, user.id);
  return json(
    { ok: true, user: { id: user.id, email: user.email, name: user.name, role: user.role } },
    200,
    { "Set-Cookie": cookieHeader(token, isSecureRequest(request)) }
  );
}
__name(login, "login");
async function logout(request, env) {
  const token = readCookie(request, COOKIE_NAME);
  await deleteSession(env, token);
  return json({ ok: true }, 200, { "Set-Cookie": clearCookieHeader() });
}
__name(logout, "logout");
function csrfOk(request, env, url) {
  if (request.headers.get("X-Requested-With") !== "XMLHttpRequest") return false;
  const origin = request.headers.get("Origin");
  if (origin) {
    try {
      const allowed = (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
      const host = new URL(origin).host;
      if (host !== url.host && !allowed.includes(host)) return false;
    } catch {
      return false;
    }
  }
  return true;
}
__name(csrfOk, "csrfOk");
async function handleReader(request, env, url, path, method) {
  if (method === "POST" && !csrfOk(request, env, url)) {
    return json({ error: "csrf_rejected" }, 403);
  }
  if (method === "POST" && path === "/api/auth/register") return registerReader(env, request);
  if (method === "POST" && path === "/api/auth/login") return loginReader(env, request);
  if (method === "POST" && path === "/api/auth/logout") return logoutReader(env, request);
  if (method === "GET" && path === "/api/auth/me") return meReader(env, request);
  if (method === "POST" && /^\/api\/articles\/\d+\/complete$/.test(path)) {
    const { reader, response } = await requireReader(env, request);
    if (response) return response;
    const articleId = Number(path.split("/")[3]);
    const res = await awardArticlePoints(env, reader, articleId);
    if (res.error === "not_found") return json({ error: "not_found" }, 404);
    return json(res);
  }
  if (method === "GET" && path === "/api/points") {
    const { reader, response } = await requireReader(env, request);
    if (response) return response;
    return json(await getPointsSummary(env, reader));
  }
  if (method === "GET" && path === "/api/points/history") {
    const { reader, response } = await requireReader(env, request);
    if (response) return response;
    const limit = clampInt(url.searchParams.get("limit"), 1, 100, 50);
    return json({ history: await getPointHistory(env, reader.id, limit) });
  }
  if (method === "POST" && path === "/api/points/ad-free") {
    const { reader, response } = await requireReader(env, request);
    if (response) return response;
    const body = await readBodyJson(request);
    const plan = clampInt(body?.plan, 0, 1e5, 0);
    const res = await spendPointsForAdFree(env, reader, plan);
    if (res.error === "invalid_plan") return json({ error: "invalid_plan" }, 400);
    if (res.error === "insufficient_points") return json({ error: "insufficient_points", points: res.points }, 409);
    return json(res);
  }
  if (method === "GET" && path === "/api/points/ad-free") {
    const { reader, response } = await requireReader(env, request);
    if (response) return response;
    return json(await getAdFreeStatus(env, reader.id));
  }
  return json({ error: "not_found" }, 404);
}
__name(handleReader, "handleReader");
async function listArticles(env, url) {
  const page = clampInt(url.searchParams.get("page"), 1, 1e3, 1);
  const limit = clampInt(url.searchParams.get("limit"), 1, 50, 12);
  const category = url.searchParams.get("category");
  const featured = url.searchParams.get("featured") === "1" ? 1 : null;
  const exclude = url.searchParams.get("exclude");
  const where = ["status = 'published'"];
  const params = [];
  if (category) {
    where.push("category = ?");
    params.push(category);
  }
  if (featured !== null) {
    where.push("featured = ?");
    params.push(featured);
  }
  if (exclude) {
    where.push("id != ?");
    params.push(clampInt(exclude, 1, 1e12, 0));
  }
  const whereSql = where.join(" AND ");
  const countRow = await env.DB.prepare(`SELECT COUNT(*) AS total FROM articles WHERE ${whereSql}`).bind(...params).first();
  const rows = await env.DB.prepare(
    `SELECT id, title, description, thumbnail, category, featured, source_url, source_name, published_at, is_automated
     FROM articles WHERE ${whereSql}
     ORDER BY published_at DESC, featured DESC, id DESC
     LIMIT ? OFFSET ?`
  ).bind(...params, limit, (page - 1) * limit).all();
  return json({ articles: rows.results || [], total: countRow?.total || 0, page, limit });
}
__name(listArticles, "listArticles");
async function getArticle(env, path) {
  const id = Number(path.split("/")[3]);
  const row = await env.DB.prepare(
    `SELECT id, title, description, content, thumbnail, category, featured,
            source_url, source_name, published_at, created_at, updated_at, is_automated
     FROM articles WHERE id = ? AND status = 'published'`
  ).bind(id).first();
  if (!row) return json({ error: "not_found" }, 404);
  const related = await env.DB.prepare(
    `SELECT id, title, description, thumbnail, category, published_at
     FROM articles WHERE status = 'published' AND category = ? AND id != ?
     ORDER BY published_at DESC, id DESC LIMIT 3`
  ).bind(row.category, id).all();
  return json({ article: row, related: related.results || [] });
}
__name(getArticle, "getArticle");
async function listCategories(env) {
  const rows = await env.DB.prepare(
    `SELECT c.id, c.name, c.name_en, c.slug, c.sort_order,
       (SELECT COUNT(*) FROM articles a WHERE a.category = c.slug AND a.status = 'published') AS article_count
     FROM categories c ORDER BY c.sort_order ASC, c.id ASC`
  ).all();
  return json({ categories: rows.results || [] });
}
__name(listCategories, "listCategories");
async function searchArticles(env, url) {
  const q = String(url.searchParams.get("q") || "").trim();
  if (!q) return json({ articles: [], total: 0, q: "" });
  const like = `%${q}%`;
  const rows = await env.DB.prepare(
    `SELECT id, title, description, thumbnail, category, featured, source_name, published_at
     FROM articles WHERE status = 'published'
       AND (title LIKE ? OR description LIKE ? OR content LIKE ? OR category LIKE ?)
     ORDER BY published_at DESC, featured DESC, id DESC LIMIT 50`
  ).bind(like, like, like, like).all();
  return json({ articles: rows.results || [], total: (rows.results || []).length, q });
}
__name(searchArticles, "searchArticles");
async function adminStats(env) {
  const total = await env.DB.prepare("SELECT COUNT(*) AS c FROM articles").first();
  const published = await env.DB.prepare("SELECT COUNT(*) AS c FROM articles WHERE status = 'published'").first();
  const drafts = await env.DB.prepare("SELECT COUNT(*) AS c FROM articles WHERE status = 'draft'").first();
  const featured = await env.DB.prepare("SELECT COUNT(*) AS c FROM articles WHERE featured = 1").first();
  const latest = await env.DB.prepare(
    `SELECT id, title, category, status, featured, published_at, updated_at
     FROM articles ORDER BY updated_at DESC, id DESC LIMIT 5`
  ).all();
  const automation = await getAutomationStatus(env);
  return json({
    stats: {
      total: total?.c || 0,
      published: published?.c || 0,
      drafts: drafts?.c || 0,
      featured: featured?.c || 0
    },
    latest: latest.results || [],
    automation
  });
}
__name(adminStats, "adminStats");
async function adminListArticles(env, url) {
  const status = url.searchParams.get("status");
  const q = String(url.searchParams.get("q") || "").trim();
  const conds = [];
  const params = [];
  if (status === "draft" || status === "published") {
    conds.push("status = ?");
    params.push(status);
  }
  if (q) {
    conds.push("(title LIKE ? OR description LIKE ?)");
    params.push(`%${q}%`, `%${q}%`);
  }
  const whereSql = conds.length ? ` WHERE ${conds.join(" AND ")}` : "";
  const rows = await env.DB.prepare(
    `SELECT id, title, description, thumbnail, category, status, featured,
            source_name, published_at, created_at, updated_at
     FROM articles${whereSql} ORDER BY updated_at DESC, id DESC LIMIT 200`
  ).bind(...params).all();
  return json({ articles: rows.results || [] });
}
__name(adminListArticles, "adminListArticles");
async function adminGetArticle(env, path) {
  const id = Number(path.split("/")[4]);
  const row = await env.DB.prepare("SELECT * FROM articles WHERE id = ?").bind(id).first();
  if (!row) return json({ error: "not_found" }, 404);
  return json({ article: row });
}
__name(adminGetArticle, "adminGetArticle");
async function adminCreateArticle(env, request) {
  const body = await readBodyJson(request);
  const data = validateArticleInput(body);
  if (data.error) return json({ error: data.error }, 400);
  const publishedAt = data.publishedAt || (data.status === "published" ? nowISO() : null);
  const res = await env.DB.prepare(
    `INSERT INTO articles
       (title, description, content, thumbnail, category, status, featured,
        source_url, source_name, published_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    data.title,
    data.description,
    data.content,
    data.thumbnail,
    data.category,
    data.status,
    data.featured,
    data.sourceUrl,
    data.sourceName,
    publishedAt,
    nowISO(),
    nowISO()
  ).run();
  const articleId = Number(res.meta.last_row_id);
  if (data.status === "published") {
    await notifyArticlePublished(env, articleId);
  }
  return json({ ok: true, id: articleId }, 201);
}
__name(adminCreateArticle, "adminCreateArticle");
async function adminUpdateArticle(env, request, path) {
  const id = Number(path.split("/")[4]);
  const existing = await env.DB.prepare("SELECT * FROM articles WHERE id = ?").bind(id).first();
  if (!existing) return json({ error: "not_found" }, 404);
  const body = await readBodyJson(request);
  const data = validateArticleInput(body);
  if (data.error) return json({ error: data.error }, 400);
  const publishedAt = data.publishedAt || (data.status === "published" && !existing.published_at ? nowISO() : existing.published_at);
  await env.DB.prepare(
    `UPDATE articles SET title=?, description=?, content=?, thumbnail=?, category=?, status=?,
       featured=?, source_url=?, source_name=?, published_at=?, updated_at=? WHERE id=?`
  ).bind(
    data.title,
    data.description,
    data.content,
    data.thumbnail,
    data.category,
    data.status,
    data.featured,
    data.sourceUrl,
    data.sourceName,
    publishedAt,
    nowISO(),
    id
  ).run();
  if (data.status === "published" && existing.status !== "published") {
    await notifyArticlePublished(env, id);
  }
  return json({ ok: true, id });
}
__name(adminUpdateArticle, "adminUpdateArticle");
async function adminDeleteArticle(env, path) {
  const id = Number(path.split("/")[4]);
  const row = await env.DB.prepare("SELECT thumbnail FROM articles WHERE id = ?").bind(id).first();
  if (!row) return json({ error: "not_found" }, 404);
  await env.DB.prepare("DELETE FROM articles WHERE id = ?").bind(id).run();
  if (env.IMAGES && row.thumbnail && row.thumbnail.startsWith("/api/images/")) {
    const key = row.thumbnail.slice("/api/images/".length);
    await env.IMAGES.delete(key).catch(() => {
    });
  }
  return json({ ok: true });
}
__name(adminDeleteArticle, "adminDeleteArticle");
function validateArticleInput(body) {
  const status = body?.status === "published" ? "published" : "draft";
  const title = String(body?.title || "").trim();
  if (!title) return { error: "title_required" };
  return {
    title: title.slice(0, 200),
    description: String(body?.description || "").slice(0, 2e3),
    content: String(body?.content || "").slice(0, 1e5),
    thumbnail: String(body?.thumbnail || "").slice(0, 1e3),
    category: String(body?.category || "other").trim().slice(0, 50),
    status,
    featured: body?.featured ? 1 : 0,
    sourceUrl: String(body?.sourceUrl || "").slice(0, 1e3) || null,
    sourceName: String(body?.sourceName || "").slice(0, 200) || null,
    publishedAt: body?.publishedAt ? String(body.publishedAt).slice(0, 32) : null
  };
}
__name(validateArticleInput, "validateArticleInput");
async function adminUpload(env, request) {
  if (!env.IMAGES) {
    return json({ error: "r2_disabled", message: "R2 storage is not configured yet. Enable R2 in the Cloudflare Dashboard first." }, 503);
  }
  const body = await readBodyJson(request);
  const contentType = String(body?.contentType || "").toLowerCase();
  const data = String(body?.data || "");
  if (!ALLOWED_UPLOAD_TYPES.includes(contentType)) {
    return json({ error: "invalid_type", message: "Only PNG / JPEG / WebP / GIF images are allowed" }, 400);
  }
  if (!data) return json({ error: "no_data" }, 400);
  let bytes;
  try {
    bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  } catch {
    return json({ error: "invalid_data" }, 400);
  }
  if (bytes.byteLength > MAX_UPLOAD_BYTES) {
    return json({ error: "too_large", message: "Image exceeds 5 MB limit" }, 413);
  }
  const ext = (contentType.split("/")[1] || "png").replace("jpeg", "jpg");
  const key = `uploads/${Date.now()}-${Math.random().toString(36).slice(2, 10)}.${ext}`;
  await env.IMAGES.put(key, bytes, {
    httpMetadata: { contentType, cacheControl: "public, max-age=31536000, immutable" }
  });
  return json({ ok: true, url: `/api/images/${key}` }, 201);
}
__name(adminUpload, "adminUpload");
async function serveImage(request, env, key) {
  if (!env.IMAGES) {
    return json({ error: "r2_disabled" }, 503);
  }
  if (!key || !/^[a-zA-Z0-9/._-]+$/.test(key) || key.includes("..")) {
    return json({ error: "not_found" }, 404);
  }
  const obj = await env.IMAGES.get(key);
  if (!obj) return json({ error: "not_found" }, 404);
  const etag = obj.httpEtag;
  if (request.headers.get("If-None-Match") === etag) {
    return new Response(null, { status: 304, headers: { ETag: etag } });
  }
  return new Response(obj.body, {
    headers: {
      "Content-Type": obj.httpMetadata?.contentType || "application/octet-stream",
      "Cache-Control": obj.httpMetadata?.cacheControl || "public, max-age=86400",
      ETag: etag
    }
  });
}
__name(serveImage, "serveImage");
var TRANSLATION_MODEL_DEFAULT = "gemini-3.1-flash-lite";
async function translateArticle(request, env) {
  const apiKey = env.TRANSLATION_API_KEY;
  if (!apiKey) return json({ error: "translation_not_configured" }, 503);
  const body = await readBodyJson(request);
  const text = String(body && body.text || "").trim();
  const target = String(body && body.target || "en").trim();
  if (!text) return json({ error: "empty_text" }, 400);
  if (text.length > 2e4) return json({ error: "text_too_long" }, 400);
  const model = env.TRANSLATION_MODEL || TRANSLATION_MODEL_DEFAULT;
  const langName = target === "ja" ? "Japanese" : "English";
  const prompt = `You are a professional news translator. Translate the following news article into ${langName}.
Keep the markdown-ish structure: keep lines starting with ## as headings, keep '- ' list items, keep blank lines between paragraphs.
Keep URLs and **bold** markers unchanged. Do not add commentary.
Return ONLY the translated text.

ARTICLE:
${text}`;
  try {
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.3, maxOutputTokens: 16384 }
        })
      }
    );
    if (!resp.ok) {
      const errText = await resp.text().catch(() => "");
      return json({ error: "translate_failed", message: `HTTP ${resp.status} ${errText.slice(0, 200)}` }, 502);
    }
    const data = await resp.json();
    const translated = ((data.candidates && data.candidates[0] && data.candidates[0].content || {}).parts || []).map((p) => p.text || "").join("").trim();
    if (!translated) return json({ error: "empty_translation" }, 502);
    return json({ translated });
  } catch (err) {
    return json({ error: "translate_failed", message: String(err && err.message || err).slice(0, 200) }, 502);
  }
}
__name(translateArticle, "translateArticle");
function ogpDecodeEntities(s) {
  return String(s || "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCharCode(parseInt(h, 16)));
}
__name(ogpDecodeEntities, "ogpDecodeEntities");
async function fetchOgpPreview(url) {
  const raw = (url.searchParams.get("url") || "").trim();
  let target;
  try {
    target = new URL(raw);
  } catch (_) {
    return json({ error: "invalid_url" }, 400);
  }
  if (!/^https?:$/.test(target.protocol)) return json({ error: "invalid_url" }, 400);
  const host = target.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".local") || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.)/.test(host) || host === "[::1]" || host.startsWith("fe80:")) {
    return json({ error: "blocked" }, 400);
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6e3);
    const resp = await fetch(target.toString(), {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; INFOLD-OGP/1.0)" },
      redirect: "follow",
      signal: controller.signal
    });
    clearTimeout(timer);
    const ct = resp.headers.get("content-type") || "";
    if (!ct.includes("text/html")) return json({ url: target.toString(), title: "", description: "", image: "" });
    const html = (await resp.text()).slice(0, 3e5);
    const grab = /* @__PURE__ */ __name((prop) => {
      const re = new RegExp(`<meta[^>]+(?:property|name)=["']` + prop + `["'][^>]*content=["']([^"']*)["']`, "i");
      const m = html.match(re);
      return m ? ogpDecodeEntities(m[1]).trim() : "";
    }, "grab");
    const title = grab("og:title") || grab("twitter:title") || (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]?.trim().slice(0, 200) || "";
    const description = grab("og:description") || grab("twitter:description") || grab("description");
    let image = grab("og:image") || grab("twitter:image");
    if (image && /^\/\//.test(image)) image = "https:" + image;
    else if (image && !/^https?:\/\//i.test(image)) image = new URL(image, target).toString();
    return json({ url: target.toString(), title: title.slice(0, 200), description: description.slice(0, 300), image });
  } catch (err) {
    return json({ error: "fetch_failed", message: String(err && err.message || err).slice(0, 200) }, 502);
  }
}
__name(fetchOgpPreview, "fetchOgpPreview");
async function adminCreateCategory(env, request) {
  const body = await readBodyJson(request);
  const name = String(body?.name || "").trim();
  const nameEn = String(body?.nameEn || "").trim() || name;
  const slug = String(body?.slug || "").trim() || slugify(name);
  if (!name || !slug) return json({ error: "invalid_request" }, 400);
  try {
    const res = await env.DB.prepare(
      `INSERT INTO categories (name, name_en, slug, sort_order)
       VALUES (?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM categories))`
    ).bind(name, nameEn, slug).run();
    return json({ ok: true, id: Number(res.meta.last_row_id) }, 201);
  } catch (err) {
    return json({ error: "duplicate_slug", message: String(err?.message || "") }, 409);
  }
}
__name(adminCreateCategory, "adminCreateCategory");
async function adminUpdateCategory(env, request, path) {
  const id = Number(path.split("/")[4]);
  const body = await readBodyJson(request);
  const name = String(body?.name || "").trim();
  const nameEn = String(body?.nameEn || "").trim() || name;
  const slug = String(body?.slug || "").trim();
  if (!name || !slug) return json({ error: "invalid_request" }, 400);
  const res = await env.DB.prepare(
    "UPDATE categories SET name=?, name_en=?, slug=?, sort_order=? WHERE id=?"
  ).bind(name, nameEn, slug, clampInt(body?.sortOrder, 0, 1e3, 0), id).run();
  if (res.meta.changes === 0) return json({ error: "not_found" }, 404);
  return json({ ok: true });
}
__name(adminUpdateCategory, "adminUpdateCategory");
async function adminDeleteCategory(env, path) {
  const id = Number(path.split("/")[4]);
  const res = await env.DB.prepare("DELETE FROM categories WHERE id=?").bind(id).run();
  if (res.meta.changes === 0) return json({ error: "not_found" }, 404);
  return json({ ok: true });
}
__name(adminDeleteCategory, "adminDeleteCategory");
var SITE_NAME = "INFOLD";
var FALLBACK_IMAGE_PATH = "/ogp.png";
var DEFAULT_TITLE = "INFOLD | \u30C6\u30AF\u30CE\u30ED\u30B8\u30FC\u30CB\u30E5\u30FC\u30B9\u30E1\u30C7\u30A3\u30A2";
var DEFAULT_DESC = "INFOLD\u306F\u3001IT\u30FBAI\u30FB\u30C6\u30AF\u30CE\u30ED\u30B8\u30FC\u306E\u6700\u65B0\u30CB\u30E5\u30FC\u30B9\u3092\u5206\u91CE\u3054\u3068\u306B\u6574\u7406\u3057\u3066\u5C4A\u3051\u308B\u30CB\u30E5\u30FC\u30B9\u30E1\u30C7\u30A3\u30A2\u3067\u3059\u3002Technology, Clearly.";
function escAttr(s) {
  return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
__name(escAttr, "escAttr");
function setMetaTag(html, attr, key, content) {
  const tag = "<meta " + attr + '="' + key + '" content="' + escAttr(content) + '">';
  const re = new RegExp("<meta " + attr + '="' + key + '"[^>]*>');
  if (re.test(html)) return html.replace(re, tag);
  return html.replace("</head>", tag + "\n</head>");
}
__name(setMetaTag, "setMetaTag");
function removeMetaTag(html, attr, key) {
  return html.replace(new RegExp("<meta " + attr + '="' + key + '"[^>]*>\\s*', "g"), "");
}
__name(removeMetaTag, "removeMetaTag");
function absoluteImageUrl(src, origin) {
  const raw = String(src || "").trim();
  if (!raw || /^data:/i.test(raw) || /^javascript:/i.test(raw)) return null;
  let u;
  try {
    if (/^\/\//.test(raw)) u = new URL("https:" + raw);
    else if (/^https?:\/\//i.test(raw)) u = new URL(raw);
    else u = new URL(raw, origin + "/");
  } catch (err) {
    return null;
  }
  if (!/^https?:$/.test(u.protocol)) return null;
  return u.toString();
}
__name(absoluteImageUrl, "absoluteImageUrl");
function textOr(value, fallback, max) {
  const s = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  if (!s) return fallback;
  return s.slice(0, max || 200);
}
__name(textOr, "textOr");
async function buildCardMeta(env, url, path) {
  const origin = url.origin;
  const brandImage = origin + FALLBACK_IMAGE_PATH;
  const meta = {
    type: "website",
    title: DEFAULT_TITLE,
    desc: DEFAULT_DESC,
    image: brandImage,
    canonical: origin + (path || "/"),
    imageIsBrand: true
  };
  const articleMatch = /^\/article\/(\d+)\/?$/.exec(path || "");
  if (articleMatch && env.DB) {
    let article = null;
    try {
      article = await env.DB.prepare(
        "SELECT title, description, thumbnail FROM articles WHERE id = ? AND status = 'published'"
      ).bind(Number(articleMatch[1])).first();
    } catch (err) {
      article = null;
    }
    if (article && article.title) {
      const ownImage = absoluteImageUrl(article.thumbnail, origin);
      return {
        type: "article",
        title: textOr(article.title, DEFAULT_TITLE, 120) + " | " + SITE_NAME,
        desc: textOr(article.description, DEFAULT_DESC, 300),
        image: ownImage || brandImage,
        canonical: origin + "/article/" + articleMatch[1],
        imageIsBrand: !ownImage
      };
    }
    return meta;
  }
  const categoryMatch = /^\/category\/([^/]+)\/?$/.exec(path || "");
  if (categoryMatch && env.DB) {
    let category = null;
    try {
      category = await env.DB.prepare(
        "SELECT name, name_en, slug FROM categories WHERE slug = ?"
      ).bind(decodeURIComponent(categoryMatch[1])).first();
    } catch (err) {
      category = null;
    }
    if (category && category.name) {
      const name = textOr(category.name, category.slug, 60);
      return {
        type: "website",
        title: name + " \u306E\u6700\u65B0\u30CB\u30E5\u30FC\u30B9 | " + SITE_NAME,
        desc: textOr(category.name_en, "", 60) ? name + " / " + category.name_en + " \u2014 " + DEFAULT_DESC : name + " \u30AB\u30C6\u30B4\u30EA\u306E\u6700\u65B0\u30CB\u30E5\u30FC\u30B9\u3002" + DEFAULT_DESC,
        image: brandImage,
        canonical: origin + "/category/" + encodeURIComponent(category.slug || categoryMatch[1]),
        imageIsBrand: true
      };
    }
    return meta;
  }
  if (path === "/articles" || path === "/articles/") {
    return {
      ...meta,
      title: "\u6700\u65B0\u30CB\u30E5\u30FC\u30B9\u4E00\u89A7 | " + SITE_NAME,
      desc: "IT\u30FBAI\u30FBWindows\u30FBAndroid\u30FBApple\u30FBWeb\u30FB\u30D7\u30ED\u30B0\u30E9\u30DF\u30F3\u30B0\u306E\u6700\u65B0\u30CB\u30E5\u30FC\u30B9\u4E00\u89A7\u3002" + DEFAULT_DESC,
      canonical: origin + "/articles"
    };
  }
  if (path === "/search" || path === "/search/") {
    return {
      ...meta,
      title: "\u691C\u7D22 | " + SITE_NAME,
      desc: "INFOLD\u306E\u8A18\u4E8B\u3092\u691C\u7D22\u3002" + DEFAULT_DESC,
      canonical: origin + "/search"
    };
  }
  return meta;
}
__name(buildCardMeta, "buildCardMeta");
async function htmlResponse(assetResp, env, url, path) {
  const headers = new Headers(assetResp.headers);
  headers.set("Cache-Control", "no-cache, must-revalidate");
  if (!(assetResp.headers.get("content-type") || "").includes("text/html")) {
    return new Response(assetResp.body, { status: assetResp.status, headers });
  }
  const meta = await buildCardMeta(env, url, path);
  let html = await assetResp.text();
  html = setMetaTag(html, "property", "og:type", meta.type);
  html = setMetaTag(html, "property", "og:site_name", SITE_NAME);
  html = setMetaTag(html, "property", "og:locale", "ja_JP");
  html = setMetaTag(html, "property", "og:locale:alternate", "en_US");
  html = setMetaTag(html, "property", "og:title", meta.title);
  html = setMetaTag(html, "property", "og:description", meta.desc);
  html = setMetaTag(html, "property", "og:url", meta.canonical);
  html = setMetaTag(html, "property", "og:image", meta.image);
  html = setMetaTag(html, "property", "og:image:alt", meta.title);
  if (meta.imageIsBrand) {
    html = setMetaTag(html, "property", "og:image:width", "1200");
    html = setMetaTag(html, "property", "og:image:height", "630");
  } else {
    html = removeMetaTag(html, "property", "og:image:width");
    html = removeMetaTag(html, "property", "og:image:height");
  }
  html = setMetaTag(html, "name", "twitter:card", "summary_large_image");
  html = setMetaTag(html, "name", "twitter:title", meta.title);
  html = setMetaTag(html, "name", "twitter:description", meta.desc);
  html = setMetaTag(html, "name", "twitter:image", meta.image);
  html = setMetaTag(html, "name", "twitter:url", meta.canonical);
  html = setMetaTag(html, "name", "description", meta.desc);
  html = html.replace(/<link rel="canonical" href="[^"]*">/, '<link rel="canonical" href="' + escAttr(meta.canonical) + '">');
  html = html.replace(/<title>[\s\S]*?<\/title>/, "<title>" + escAttr(meta.title) + "</title>");
  headers.delete("Content-Length");
  headers.set("Content-Type", "text/html; charset=utf-8");
  return new Response(html, { status: assetResp.status, headers });
}
__name(htmlResponse, "htmlResponse");
export {
  index_default as default
};
//# sourceMappingURL=index.js.map
