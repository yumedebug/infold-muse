var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// worker/src/util.js
function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...extraHeaders }
  });
}
__name(json, "json");
var pad = /* @__PURE__ */ __name((n) => String(n).padStart(2, "0"), "pad");
function jstNow() {
  return new Date((/* @__PURE__ */ new Date()).toLocaleString("en-US", { timeZone: "Asia/Tokyo" }));
}
__name(jstNow, "jstNow");
function jstDateStr(d = jstNow()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
__name(jstDateStr, "jstDateStr");
function nowISO() {
  return (/* @__PURE__ */ new Date()).toISOString();
}
__name(nowISO, "nowISO");
function slugify(s) {
  return String(s || "").toLowerCase().normalize("NFKC").replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9fff-]+/g, "-").replace(/^-+|-+$/g, "");
}
__name(slugify, "slugify");
function clampInt(v, min, max, def) {
  const n = parseInt(v, 10);
  if (Number.isNaN(n)) return def;
  return Math.min(max, Math.max(min, n));
}
__name(clampInt, "clampInt");
function readBodyJson(request) {
  return request.json().catch(() => null);
}
__name(readBodyJson, "readBodyJson");
function isSecureRequest(request) {
  const url = new URL(request.url);
  return url.protocol === "https:" || request.headers.get("x-forwarded-proto") === "https";
}
__name(isSecureRequest, "isSecureRequest");

// worker/src/auth.js
var COOKIE_NAME = "infold_session";
var PBKDF2_ITERATIONS = 1e5;
var SESSION_DAYS = 7;
function b64(bytes) {
  return btoa(String.fromCharCode(...bytes));
}
__name(b64, "b64");
function unb64(s) {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}
__name(unb64, "unb64");
async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    key,
    256
  );
  return `pbkdf2$${PBKDF2_ITERATIONS}$${b64(salt)}$${b64(new Uint8Array(bits))}`;
}
__name(hashPassword, "hashPassword");
async function verifyPassword(password, stored) {
  try {
    const parts = String(stored || "").split("$");
    if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
    const iterations = parseInt(parts[1], 10);
    if (!Number.isInteger(iterations) || iterations <= 0) return false;
    const salt = unb64(parts[2]);
    const expected = unb64(parts[3]);
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
    const bits = new Uint8Array(
      await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations, hash: "SHA-256" }, key, 256)
    );
    if (bits.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < bits.length; i++) diff |= bits[i] ^ expected[i];
    return diff === 0;
  } catch {
    return false;
  }
}
__name(verifyPassword, "verifyPassword");
function randomToken() {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}
__name(randomToken, "randomToken");
async function sha256hex(s) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
__name(sha256hex, "sha256hex");
async function createSession(env, userId) {
  const token = randomToken();
  const hash = await sha256hex(token);
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  await env.DB.prepare(
    "INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)"
  ).bind(crypto.randomUUID(), userId, hash, expiresAt).run();
  return token;
}
__name(createSession, "createSession");
async function deleteSession(env, token) {
  if (!token) return;
  const hash = await sha256hex(token);
  await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(hash).run();
}
__name(deleteSession, "deleteSession");
async function getSessionUser(env, request) {
  const token = readCookie(request, COOKIE_NAME);
  if (!token) return null;
  const hash = await sha256hex(token);
  const row = await env.DB.prepare(
    `SELECT u.id, u.email, u.name, u.role, s.expires_at AS expires_at
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ?`
  ).bind(hash).first();
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(hash).run();
    return null;
  }
  return { id: row.id, email: row.email, name: row.name, role: row.role };
}
__name(getSessionUser, "getSessionUser");
function cookieHeader(token, secure) {
  const parts = [
    `${COOKIE_NAME}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${SESSION_DAYS * 86400}`
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}
__name(cookieHeader, "cookieHeader");
function clearCookieHeader() {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}
__name(clearCookieHeader, "clearCookieHeader");
function readCookie(request, name) {
  const header = request.headers.get("Cookie") || "";
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > -1 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}
__name(readCookie, "readCookie");
async function requireAdmin(env, request) {
  const user = await getSessionUser(env, request);
  if (!user) return { user: null, response: json({ error: "unauthorized", message: "Not authenticated" }, 401) };
  if (user.role !== "admin") return { user: null, response: json({ error: "forbidden", message: "Forbidden" }, 403) };
  return { user, response: null };
}
__name(requireAdmin, "requireAdmin");

// worker/src/push.js
var PUSH_WINDOW_MS = 70 * 60 * 1e3;
var FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
var FCM_TOKEN_URL = "https://oauth2.googleapis.com/token";
async function registerPushDevice(request, env) {
  const body = await readBodyJson(request);
  const token = String(body?.token || "").trim();
  const platform = String(body?.platform || "android").trim().slice(0, 20);
  if (!token || token.length < 10 || token.length > 4096) {
    return json({ error: "invalid_token" }, 400);
  }
  const now = nowISO();
  await env.DB.prepare(
    `INSERT INTO push_devices (token, platform, created_at, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(token) DO UPDATE SET platform = excluded.platform, updated_at = excluded.updated_at`
  ).bind(token, platform, now, now).run();
  return json({ ok: true });
}
__name(registerPushDevice, "registerPushDevice");
async function unregisterPushDevice(request, env) {
  const body = await readBodyJson(request);
  const token = String(body?.token || "").trim();
  if (!token) return json({ ok: true });
  await env.DB.prepare("DELETE FROM push_devices WHERE token = ?").bind(token).run();
  return json({ ok: true });
}
__name(unregisterPushDevice, "unregisterPushDevice");
async function handlePushNotifications(env) {
  if (!isFcmConfigured(env)) return { ok: false, reason: "fcm not configured" };
  const cutoff = new Date(Date.now() - PUSH_WINDOW_MS).toISOString();
  const rows = await env.DB.prepare(
    `SELECT a.id, a.title
     FROM articles a
     WHERE a.status = 'published' AND a.published_at > ?
       AND NOT EXISTS (SELECT 1 FROM push_notifications p WHERE p.article_id = a.id)
     ORDER BY a.published_at ASC LIMIT 20`
  ).bind(cutoff).all();
  const articles = rows.results || [];
  if (!articles.length) return { ok: true, sent: 0 };
  const devices = await env.DB.prepare(
    "SELECT token FROM push_devices ORDER BY id DESC LIMIT 5000"
  ).all();
  const tokens = (devices.results || []).map((d) => d.token);
  let sent = 0;
  for (const article of articles) {
    if (!tokens.length) break;
    const results = await Promise.allSettled(
      tokens.map((token) => sendFcmMessage(env, token, article).catch(async (err) => {
        if (err && (err.status === 404 || err.status === 400)) {
          await env.DB.prepare("DELETE FROM push_devices WHERE token = ?").bind(token).run();
        }
        return null;
      }))
    );
    const okCount = results.filter((r) => r.status === "fulfilled" && r.value === true).length;
    if (okCount > 0) {
      await env.DB.prepare(
        "INSERT OR IGNORE INTO push_notifications (article_id, sent_at) VALUES (?, ?)"
      ).bind(article.id, nowISO()).run();
      sent += 1;
    }
  }
  return { ok: true, sent };
}
__name(handlePushNotifications, "handlePushNotifications");
async function notifyArticlePublished(env, articleId) {
  if (!isFcmConfigured(env)) return;
  try {
    const row = await env.DB.prepare(
      `SELECT a.id, a.title FROM articles a
       WHERE a.id = ? AND a.status = 'published'
         AND NOT EXISTS (SELECT 1 FROM push_notifications p WHERE p.article_id = a.id)`
    ).bind(articleId).first();
    if (!row) return;
    const devices = await env.DB.prepare(
      "SELECT token FROM push_devices ORDER BY id DESC LIMIT 5000"
    ).all();
    const tokens = (devices.results || []).map((d) => d.token);
    if (!tokens.length) return;
    await Promise.allSettled(tokens.map((token) => sendFcmMessage(env, token, row)));
    await env.DB.prepare(
      "INSERT OR IGNORE INTO push_notifications (article_id, sent_at) VALUES (?, ?)"
    ).bind(articleId, nowISO()).run();
  } catch (err) {
    console.log(`[push] notifyArticlePublished failed: ${String(err && err.message || err).slice(0, 300)}`);
  }
}
__name(notifyArticlePublished, "notifyArticlePublished");
function isFcmConfigured(env) {
  return Boolean(env.FCM_PROJECT_ID && env.FCM_CLIENT_EMAIL && env.FCM_PRIVATE_KEY);
}
__name(isFcmConfigured, "isFcmConfigured");
async function sendFcmMessage(env, token, article) {
  const accessToken = await getFcmAccessToken(env);
  if (!accessToken) throw new Error("no access token");
  const resp = await fetch(
    `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(env.FCM_PROJECT_ID)}/messages:send`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`
      },
      body: JSON.stringify({
        message: {
          token,
          notification: {
            title: "INFOLD",
            body: String(article.title || "\u65B0\u3057\u3044\u8A18\u4E8B\u304C\u516C\u958B\u3055\u308C\u307E\u3057\u305F").slice(0, 200)
          },
          data: {
            article_id: String(article.id),
            click_action: "OPEN_ARTICLE"
          },
          android: {
            notification: {
              channel_id: "new_articles",
              priority: "HIGH"
            }
          }
        }
      })
    }
  );
  if (!resp.ok) {
    const err = new Error(`FCM HTTP ${resp.status}`);
    err.status = resp.status;
    throw err;
  }
  return true;
}
__name(sendFcmMessage, "sendFcmMessage");
async function getFcmAccessToken(env) {
  const clientEmail = env.FCM_CLIENT_EMAIL;
  const keyBase64 = env.FCM_PRIVATE_KEY;
  const now = Math.floor(Date.now() / 1e3);
  const header = { alg: "RS256", typ: "JWT" };
  const claims = {
    iss: clientEmail,
    scope: FCM_SCOPE,
    aud: FCM_TOKEN_URL,
    iat: now,
    exp: now + 3600
  };
  const enc = /* @__PURE__ */ __name((obj) => btoa(JSON.stringify(obj)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""), "enc");
  const signingInput = `${enc(header)}.${enc(claims)}`;
  const key = await importServiceAccountKey(keyBase64);
  const sigBytes = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(signingInput)
  );
  const signature = btoa(String.fromCharCode(...new Uint8Array(sigBytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const jwt = `${signingInput}.${signature}`;
  const resp = await fetch(FCM_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=${encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer")}&assertion=${encodeURIComponent(jwt)}`
  });
  if (!resp.ok) throw new Error(`OAuth token HTTP ${resp.status}`);
  const data = await resp.json();
  return data && data.access_token ? data.access_token : null;
}
__name(getFcmAccessToken, "getFcmAccessToken");
async function importServiceAccountKey(keyBase64) {
  let pem = keyBase64;
  if (!/^-----BEGIN/.test(pem.trim())) {
    try {
      pem = atob(String(keyBase64).trim());
    } catch {
      throw new Error("FCM_PRIVATE_KEY must be base64-encoded PEM");
    }
  }
  const body = pem.replace(/-----BEGIN [^-]+-----/, "").replace(/-----END [^-]+-----/, "").replace(/\s+/g, "");
  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return crypto.subtle.importKey(
    "pkcs8",
    bytes,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
}
__name(importServiceAccountKey, "importServiceAccountKey");

// worker/src/openrouter.js
var OPENROUTER_CHAT_URL = "https://openrouter.ai/api/v1/chat/completions";
var OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";
var DEFAULT_MODEL = "openrouter/free";
var API_KEY_SETTING = "openrouter_api_key";
var MIN_API_KEY_LENGTH = 20;
var DEFAULT_DAILY_LIMIT = 10;
var MAX_SOURCE_TEXT = 14e3;
var RSS_SOURCES = [
  { name: "Google News", url: "https://news.google.com/rss?hl=ja&gl=JP&ceid=JP:ja&topic=tc" },
  { name: "GIZMODO", url: "https://www.gizmodo.jp/index.xml" },
  { name: "GIGAZINE", url: "https://gigazine.net/news/rss_2.0/" }
];
var CATEGORY_ALIASES = {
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
var OpenRouterError = class extends Error {
  static {
    __name(this, "OpenRouterError");
  }
  constructor(code, message, status = 502, extra = {}) {
    super(message);
    this.name = "OpenRouterError";
    this.code = code;
    this.status = status;
    Object.assign(this, extra);
  }
};
async function resolveApiKey(env) {
  let stored = "";
  try {
    stored = String(await getSetting(env, API_KEY_SETTING, "") || "").trim();
  } catch (_) {
    stored = "";
  }
  if (stored) return { key: stored, source: "setting" };
  const fromEnv = String(env.OPENROUTER_API_KEY || "").trim();
  if (fromEnv) return { key: fromEnv, source: "env" };
  return { key: "", source: "none" };
}
__name(resolveApiKey, "resolveApiKey");
async function isOpenRouterConfigured(env) {
  return !!(await resolveApiKey(env)).key;
}
__name(isOpenRouterConfigured, "isOpenRouterConfigured");
function getOpenRouterModel(env, settingModel = "") {
  return String(env.OPENROUTER_MODEL || settingModel || DEFAULT_MODEL).trim();
}
__name(getOpenRouterModel, "getOpenRouterModel");
function isFreeModelId(model) {
  const id = String(model || "").trim();
  return /:free$/i.test(id) || id === "openrouter/free";
}
__name(isFreeModelId, "isFreeModelId");
function makeError(code, message, status = 502, extra = {}) {
  return new OpenRouterError(code, message, status, extra);
}
__name(makeError, "makeError");
async function getSetting(env, key, fallback = "") {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first();
  return row ? row.value : fallback;
}
__name(getSetting, "getSetting");
async function setSetting(env, key, value) {
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).bind(key, value, nowISO()).run();
}
__name(setSetting, "setSetting");
function parseBool(value, fallback = true) {
  if (value === void 0 || value === null || value === "") return fallback;
  return value === "1" || value === 1 || value === true || value === "true";
}
__name(parseBool, "parseBool");
async function getConfig(env) {
  const [enabledRaw, autoGenerateRaw, autoPublishRaw, limitRaw, settingModel, apiKey] = await Promise.all([
    getSetting(env, "openrouter_enabled", "1"),
    getSetting(env, "openrouter_auto_generate", "1"),
    getSetting(env, "openrouter_auto_publish", "1"),
    getSetting(env, "openrouter_daily_limit", String(DEFAULT_DAILY_LIMIT)),
    getSetting(env, "openrouter_model", ""),
    resolveApiKey(env)
  ]);
  const model = getOpenRouterModel(env, settingModel);
  return {
    enabled: parseBool(enabledRaw, true),
    autoGenerate: parseBool(autoGenerateRaw, true),
    autoPublish: parseBool(autoPublishRaw, true),
    dailyLimit: clampInt(limitRaw, 1, 100, DEFAULT_DAILY_LIMIT),
    model,
    modelSource: env.OPENROUTER_MODEL ? "env" : settingModel ? "setting" : "default",
    freeModel: isFreeModelId(model),
    apiKey: apiKey.key,
    apiKeySource: apiKey.source,
    configured: !!apiKey.key
  };
}
__name(getConfig, "getConfig");
async function checkOpenRouterModel(env, model, apiKey = "") {
  const key = String(apiKey || "") || (await resolveApiKey(env)).key;
  if (!key) {
    return { ok: false, error: "not_configured", message: "OpenRouter API key is not configured" };
  }
  const id = String(model || "").trim();
  if (!isFreeModelId(id)) {
    return { ok: false, error: "free_model_required", message: `Model must be a free model: ${id}` };
  }
  let resp;
  try {
    resp = await fetch(OPENROUTER_MODELS_URL, {
      headers: {
        Authorization: `Bearer ${key}`,
        "HTTP-Referer": "https://infold.f5.si",
        "X-Title": "INFOLD"
      }
    });
  } catch (err) {
    return { ok: false, error: "connection_failed", message: String(err && err.message || err).slice(0, 300) };
  }
  if (!resp.ok) {
    const text = String(await resp.text().catch(() => "")).replace(/\s+/g, " ").trim();
    return {
      ok: false,
      error: "models_request_failed",
      message: `HTTP ${resp.status}${text ? " " + text.slice(0, 200) : ""}`
    };
  }
  let data;
  try {
    data = await resp.json();
  } catch (_) {
    data = null;
  }
  if (!data || !Array.isArray(data.data)) {
    return { ok: false, error: "models_request_failed", message: "Unexpected response from the models endpoint" };
  }
  const found = data.data.find((m) => m && m.id === id);
  if (!found) {
    return { ok: false, error: "model_unavailable", message: `Free model is not currently available: ${id}` };
  }
  const pricing = found.pricing || {};
  const promptPrice = Number(pricing.prompt || 0);
  const completionPrice = Number(pricing.completion || 0);
  if (promptPrice !== 0 || completionPrice !== 0) {
    return { ok: false, error: "not_free_model", message: `Model is not free: ${id}` };
  }
  return {
    ok: true,
    model: id,
    name: found.name || id,
    contextLength: found.context_length || 0,
    pricing: { prompt: pricing.prompt || "0", completion: pricing.completion || "0" }
  };
}
__name(checkOpenRouterModel, "checkOpenRouterModel");
async function getOpenRouterStatus(env) {
  const config = await getConfig(env);
  const today = jstDateStr();
  let todayCounts = { today: 0, success: 0, failed: 0, review: 0 };
  let articleCounts = { drafts: 0, published: 0 };
  try {
    const r = await env.DB.prepare(
      `SELECT COUNT(*) AS today,
         COALESCE(SUM(CASE WHEN status IN ('draft','published') THEN 1 ELSE 0 END), 0) AS success,
         COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
         COALESCE(SUM(CASE WHEN status = 'needs_review' THEN 1 ELSE 0 END), 0) AS review
       FROM ai_generations WHERE created_date = ?`
    ).bind(today).first();
    if (r) todayCounts = {
      today: Number(r.today) || 0,
      success: Number(r.success) || 0,
      failed: Number(r.failed) || 0,
      review: Number(r.review) || 0
    };
    const a = await env.DB.prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN status = 'draft' THEN 1 ELSE 0 END), 0) AS drafts,
         COALESCE(SUM(CASE WHEN status = 'published' THEN 1 ELSE 0 END), 0) AS published
       FROM articles`
    ).first();
    if (a) articleCounts = { drafts: Number(a.drafts) || 0, published: Number(a.published) || 0 };
  } catch (err) {
    todayCounts = { today: 0, success: 0, failed: 0, review: 0, migrationRequired: true };
    articleCounts = { drafts: 0, published: 0 };
  }
  return {
    provider: "OpenRouter",
    configured: config.configured,
    enabled: config.enabled,
    autoGenerate: config.autoGenerate,
    autoPublish: config.autoPublish,
    dailyLimit: config.dailyLimit,
    model: config.model,
    modelSource: config.modelSource,
    freeModel: isFreeModelId(config.model),
    apiKeySet: config.configured,
    apiKeySource: config.apiKeySource,
    apiKeyLocation: config.apiKeySource === "setting" ? "Saved from the admin screen (D1)" : config.apiKeySource === "env" ? "Cloudflare Workers Secrets (OPENROUTER_API_KEY)" : "Not configured",
    today: todayCounts,
    articles: articleCounts
  };
}
__name(getOpenRouterStatus, "getOpenRouterStatus");
async function updateOpenRouterSettings(env, body) {
  const model = String(body?.model || "").trim();
  if (model && !isFreeModelId(model)) {
    throw makeError("free_model_required", "Only free OpenRouter models can be used", 400);
  }
  const apiKey = String(body?.apiKey || "").trim();
  if (apiKey) {
    if (apiKey.length < MIN_API_KEY_LENGTH) {
      throw makeError("invalid_api_key", "That API key looks too short", 400);
    }
    await setSetting(env, API_KEY_SETTING, apiKey);
  } else if (body?.clearApiKey === true) {
    await env.DB.prepare("DELETE FROM settings WHERE key = ?").bind(API_KEY_SETTING).run();
  }
  if (body?.enabled !== void 0) {
    await setSetting(env, "openrouter_enabled", body.enabled ? "1" : "0");
  }
  if (body?.autoGenerate !== void 0) {
    await setSetting(env, "openrouter_auto_generate", body.autoGenerate ? "1" : "0");
  }
  if (body?.autoPublish !== void 0) {
    await setSetting(env, "openrouter_auto_publish", body.autoPublish ? "1" : "0");
  }
  if (body?.dailyLimit !== void 0) {
    await setSetting(env, "openrouter_daily_limit", String(clampInt(body.dailyLimit, 1, 100, DEFAULT_DAILY_LIMIT)));
  }
  if (model) {
    await setSetting(env, "openrouter_model", model);
  }
  return getOpenRouterStatus(env);
}
__name(updateOpenRouterSettings, "updateOpenRouterSettings");
function stripTags(s) {
  return String(s || "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCharCode(parseInt(h, 16))).replace(/\s+/g, " ").trim();
}
__name(stripTags, "stripTags");
function extractTag(body, tag) {
  const m = String(body || "").match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
  return m ? m[1] : "";
}
__name(extractTag, "extractTag");
function extractFirstImage(html) {
  const m = String(html || "").match(/<img[^>]+src=["']([^"']+)["']/i);
  return m && /^https?:\/\//i.test(m[1]) ? m[1] : "";
}
__name(extractFirstImage, "extractFirstImage");
function parseRss(xml, fallbackSource) {
  const items = [];
  const itemRe = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while (m = itemRe.exec(String(xml || ""))) {
    const body = m[1];
    const title = stripTags(extractTag(body, "title"));
    const link = stripTags(extractTag(body, "link"));
    const pubDate = stripTags(extractTag(body, "pubDate"));
    const descRaw = extractTag(body, "description");
    const desc = stripTags(descRaw);
    const sourceMatch = descRaw.match(/<font[^>]*color=["']?#6f6f6f["']?[^>]*>([\s\S]*?)<\/font>/i);
    const source = stripTags(sourceMatch ? sourceMatch[1] : "") || (String(title).includes(" - ") ? String(title).split(" - ").pop() : "") || fallbackSource;
    const enclosure = body.match(/<enclosure[^>]+url=["']([^"']+)["']/i);
    const media = body.match(/<media:content[^>]+url=["']([^"']+)["']/i);
    const image = (enclosure && /^https?:\/\//i.test(enclosure[1]) ? enclosure[1] : "") || (media && /^https?:\/\//i.test(media[1]) ? media[1] : "") || extractFirstImage(descRaw);
    if (!title || !link || !/^https?:/i.test(link)) continue;
    items.push({
      title: title.slice(0, 300),
      link,
      pubDate,
      description: desc.slice(0, 1200),
      source: String(source || fallbackSource).slice(0, 120),
      image
    });
  }
  return items;
}
__name(parseRss, "parseRss");
async function fetchRssSources() {
  const jobs = RSS_SOURCES.map(async (src) => {
    try {
      const resp = await fetch(src.url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
          Accept: "application/rss+xml, application/xml, text/xml, */*"
        },
        signal: AbortSignal.timeout(15e3)
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const xml = await resp.text();
      const items = parseRss(xml, src.name);
      return items.slice(0, 12);
    } catch (err) {
      console.log(`[openrouter] RSS source ${src.name} failed: ${String(err && err.message || err).slice(0, 200)}`);
      return [];
    }
  });
  const results = await Promise.allSettled(jobs);
  return results.flatMap((r) => r.status === "fulfilled" ? r.value : []);
}
__name(fetchRssSources, "fetchRssSources");
async function upsertNewsItem(env, item) {
  await env.DB.prepare(
    `INSERT INTO ai_news_items
       (source_url, title, source_name, published_at, description, raw_content, image_url, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'new', ?, ?)
     ON CONFLICT(source_url) DO UPDATE SET
       title = excluded.title,
       source_name = excluded.source_name,
       published_at = COALESCE(excluded.published_at, ai_news_items.published_at),
       description = excluded.description,
       raw_content = CASE WHEN length(excluded.raw_content) > length(ai_news_items.raw_content)
                          THEN excluded.raw_content ELSE ai_news_items.raw_content END,
       image_url = COALESCE(NULLIF(excluded.image_url, ''), ai_news_items.image_url),
       updated_at = excluded.updated_at`
  ).bind(
    item.link,
    String(item.title || "").slice(0, 300),
    String(item.source || "").slice(0, 120),
    item.pubDate ? new Date(item.pubDate).toISOString() : null,
    String(item.description || "").slice(0, 1500),
    String(item.description || "").slice(0, MAX_SOURCE_TEXT),
    String(item.image || "").slice(0, 1e3),
    nowISO(),
    nowISO()
  ).run();
}
__name(upsertNewsItem, "upsertNewsItem");
async function syncNewsItems(env) {
  let count = 0;
  const rss = await fetchRssSources();
  for (const item of rss.slice(0, 30)) {
    try {
      await upsertNewsItem(env, item);
      count += 1;
    } catch (err) {
      console.log(`[openrouter] news upsert failed: ${String(err && err.message || err).slice(0, 200)}`);
    }
  }
  try {
    const rows = await env.DB.prepare(
      `SELECT title, source_url, source_name, published_at, description, content, thumbnail
       FROM articles WHERE source_name = 'ITFIS' AND source_url IS NOT NULL AND source_url != ''
       ORDER BY published_at DESC, id DESC LIMIT 12`
    ).all();
    for (const row of rows.results || []) {
      try {
        await upsertNewsItem(env, {
          title: row.title,
          link: row.source_url,
          source: row.source_name || "ITFIS",
          pubDate: row.published_at,
          description: row.description || "",
          raw_content: row.content || "",
          image: row.thumbnail || ""
        });
        count += 1;
      } catch (_) {
      }
    }
  } catch (err) {
    console.log(`[openrouter] ITFIS source sync failed: ${String(err && err.message || err).slice(0, 200)}`);
  }
  return count;
}
__name(syncNewsItems, "syncNewsItems");
async function listNewsItems(env, limit = 50) {
  const rows = await env.DB.prepare(
    `SELECT n.*,
       (SELECT g.id FROM ai_generations g WHERE g.news_item_id = n.id ORDER BY g.id DESC LIMIT 1) AS generation_id,
       (SELECT g.status FROM ai_generations g WHERE g.news_item_id = n.id ORDER BY g.id DESC LIMIT 1) AS generation_status,
       (SELECT g.article_id FROM ai_generations g WHERE g.news_item_id = n.id ORDER BY g.id DESC LIMIT 1) AS article_id
     FROM ai_news_items n
     ORDER BY COALESCE(n.published_at, n.created_at) DESC, n.id DESC
     LIMIT ?`
  ).bind(clampInt(limit, 1, 100, 50)).all();
  return rows.results || [];
}
__name(listNewsItems, "listNewsItems");
async function listGoogleNewsCandidates(env, limit = 6) {
  const rows = await env.DB.prepare(
    `SELECT n.* FROM ai_news_items n
     WHERE n.source_url LIKE 'https://news.google.com/%'
       AND NOT EXISTS (
         SELECT 1 FROM ai_generations g
         WHERE g.news_item_id = n.id AND g.status IN ('draft', 'published')
       )
     ORDER BY COALESCE(n.published_at, n.created_at) DESC, n.id DESC
     LIMIT ?`
  ).bind(clampInt(limit, 1, 100, 6)).all();
  return rows.results || [];
}
__name(listGoogleNewsCandidates, "listGoogleNewsCandidates");
async function getNewsItem(env, id) {
  return env.DB.prepare("SELECT * FROM ai_news_items WHERE id = ?").bind(Number(id)).first();
}
__name(getNewsItem, "getNewsItem");
function isPublicHttpUrl(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch (_) {
    return false;
  }
  if (!/^https?:$/i.test(u.protocol)) return false;
  const host = u.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".local") || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.)/.test(host) || host === "[::1]" || host.startsWith("fe80:")) return false;
  return true;
}
__name(isPublicHttpUrl, "isPublicHttpUrl");
function htmlToReadableText(html) {
  let s = String(html || "");
  s = s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<noscript[\s\S]*?<\/noscript>/gi, " ").replace(/<(nav|header|footer|aside|form|iframe|svg|video|audio)[^>]*>[\s\S]*?<\/\1>/gi, " ").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|section|article|h[1-6]|li|blockquote|tr)>/gi, "\n\n").replace(/<[^>]*>/g, " ");
  s = stripTags(s).replace(/[ \t]+/g, " ").replace(/\n[ \t]+/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return s.slice(0, MAX_SOURCE_TEXT);
}
__name(htmlToReadableText, "htmlToReadableText");
async function fetchSourceText(url) {
  if (!isPublicHttpUrl(url)) return "";
  try {
    const resp = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml"
      },
      redirect: "follow",
      signal: AbortSignal.timeout(12e3)
    });
    if (!resp.ok) return "";
    const ct = resp.headers.get("content-type") || "";
    if (!/text\/html|application\/xhtml\+xml/i.test(ct)) return "";
    const html = (await resp.text()).slice(0, 4e5);
    const text = htmlToReadableText(html);
    return text.length >= 180 ? text : "";
  } catch (_) {
    return "";
  }
}
__name(fetchSourceText, "fetchSourceText");
var SYSTEM_PROMPT = `\u3042\u306A\u305F\u306F\u30C6\u30AF\u30CE\u30ED\u30B8\u30FC\u30CB\u30E5\u30FC\u30B9\u30E1\u30C7\u30A3\u30A2\u300CINFOLD\u300D\u306E\u65E5\u672C\u8A9E\u30CB\u30E5\u30FC\u30B9\u8A18\u8005\u3067\u3059\u3002
\u8AAD\u8005\u304C\u5358\u306A\u308B\u8981\u7D04\u3067\u306F\u306A\u304F\u3001\u30CB\u30E5\u30FC\u30B9\u306E\u610F\u5473\u3068\u80CC\u666F\u3092\u7406\u89E3\u3067\u304D\u308B\u72EC\u7ACB\u3057\u305F\u8A18\u4E8B\u3092\u66F8\u304D\u307E\u3059\u3002
\u4E8B\u5B9F\u3068\u63A8\u6E2C\u3092\u660E\u78BA\u306B\u533A\u5225\u3057\u3001\u5143\u60C5\u5831\u306B\u306A\u3044\u4E8B\u5B9F\u30FB\u6570\u5B57\u30FB\u767A\u8A00\u30FB\u88FD\u54C1\u4ED5\u69D8\u3092\u7D76\u5BFE\u306B\u5275\u4F5C\u3057\u307E\u305B\u3093\u3002
\u5143\u8A18\u4E8B\u306E\u6587\u7AE0\u3092\u5927\u91CF\u306B\u30B3\u30D4\u30FC\u305B\u305A\u3001\u72EC\u81EA\u306E\u6587\u7AE0\u3068\u3057\u3066\u518D\u69CB\u6210\u3057\u307E\u3059\u3002`;
function buildPrompt(item, sourceText) {
  return `\u4EE5\u4E0B\u306E\u30CB\u30E5\u30FC\u30B9\u60C5\u5831\u3060\u3051\u3092\u4E8B\u5B9F\u306E\u51FA\u5178\u3068\u3057\u3066\u3001INFOLD\u7528\u306E\u65E5\u672C\u8A9E\u30CB\u30E5\u30FC\u30B9\u8A18\u4E8B\u30921\u672C\u57F7\u7B46\u3057\u3066\u304F\u3060\u3055\u3044\u3002

\u3010\u53B3\u5B88\u30EB\u30FC\u30EB\u3011
- \u63D0\u4F9B\u3055\u308C\u305F\u60C5\u5831\u306B\u542B\u307E\u308C\u308B\u4E8B\u5B9F\u3060\u3051\u3092\u4F7F\u3046\u3002\u5B58\u5728\u3057\u306A\u3044\u767A\u8868\u3001\u6570\u5B57\u3001\u65E5\u4ED8\u3001\u4F01\u696D\u767A\u8A00\u3001\u88FD\u54C1\u4ED5\u69D8\u3092\u8FFD\u52A0\u3057\u306A\u3044\u3002
- \u60C5\u5831\u304C\u4E0D\u8DB3\u3057\u3066\u3044\u308B\u5834\u5408\u306F\u7121\u7406\u306B\u8A18\u4E8B\u3092\u4F5C\u3089\u305A\u3001{"status":"needs_review","reason":"..."} \u3060\u3051\u3092\u8FD4\u3059\u3002
- \u5143\u8A18\u4E8B\u306E\u6587\u7AE0\u3092\u5927\u91CF\u306B\u30B3\u30D4\u30FC\u3057\u306A\u3044\u3002\u72EC\u7ACB\u3057\u305F\u6587\u7AE0\u3068\u3057\u3066\u518D\u69CB\u6210\u3059\u308B\u3002
- \u81EA\u7136\u306A\u65E5\u672C\u8A9E\u3067\u3001\u76F4\u8A33\u8ABF\u30FB\u8A87\u5F35\u30FB\u6C34\u5897\u3057\u3092\u907F\u3051\u308B\u3002\u5C02\u9580\u7528\u8A9E\u306B\u306F\u5FC5\u8981\u306B\u5FDC\u3058\u3066\u77ED\u3044\u8AAC\u660E\u3092\u4ED8\u3051\u308B\u3002
- \u30BF\u30A4\u30C8\u30EB\u306F32\u301C70\u5B57\u7A0B\u5EA6\u3002\u30EA\u30FC\u30C9\u6587\u306F120\u301C220\u5B57\u7A0B\u5EA6\u3002
- \u672C\u6587\u306F\u300C\u898B\u51FA\u3057\u300D\u3068\u300C\u6BB5\u843D\u300D\u306E\u914D\u5217\u3067\u69CB\u6210\u3059\u308B\u3002\u898B\u51FA\u3057\u306F2\u301C4\u500B\u3001\u672C\u6587\u5168\u4F53\u306F800\u301C1800\u5B57\u7A0B\u5EA6\u3092\u76EE\u5B89\u306B\u3059\u308B\u3002
- \u8A18\u4E8B\u306E\u69CB\u6210\u306F\u6B21\u306E\u6D41\u308C\u306B\u3059\u308B: \u30CB\u30E5\u30FC\u30B9\u306E\u8A73\u7D30 \u2192 \u6280\u8853\u7684\u30FB\u793E\u4F1A\u7684\u80CC\u666F \u2192 \u4ECA\u5F8C\u306E\u5F71\u97FF\u3084\u6CE8\u76EE\u70B9 \u2192 \u307E\u3068\u3081\u3002
- category \u306F\u6B21\u306E\u3044\u305A\u308C\u304B1\u3064: IT / AI / Windows / Android / Apple / Web / Programming / Other
- sources \u306B\u306F\u5143\u8A18\u4E8B\u306E\u60C5\u5831\u6E90\u3060\u3051\u3092\u5165\u308C\u308B\u3002
- editorial_notes \u306B\u306F\u3001\u78BA\u8A8D\u304C\u5FC5\u8981\u306A\u60C5\u5831\u3084\u4E0D\u78BA\u304B\u306A\u70B9\u3092\u66F8\u304F\u3002\u7121\u3051\u308C\u3070\u7A7A\u6587\u5B57\u3002
- \u51FA\u529B\u306FJSON\u30AA\u30D6\u30B8\u30A7\u30AF\u30C8\u306E\u307F\u3002Markdown\u306E\u30B3\u30FC\u30C9\u30D6\u30ED\u30C3\u30AF\u3084\u8AAC\u660E\u6587\u3092\u4ED8\u3051\u306A\u3044\u3002

\u3010\u30CB\u30E5\u30FC\u30B9\u60C5\u5831\u3011
\u30BF\u30A4\u30C8\u30EB: ${item.title}
\u60C5\u5831\u6E90: ${item.source_name || item.source_name || "\u4E0D\u660E"}
\u516C\u958B\u65E5\u6642: ${item.published_at || "\u4E0D\u660E"}
RSS\u6982\u8981: ${item.description || "\u306A\u3057"}
\u5143\u8A18\u4E8BURL: ${item.source_url}

\u3010\u53D6\u5F97\u3067\u304D\u305F\u5143\u8A18\u4E8B\u672C\u6587\uFF08\u53C2\u8003\u3002\u7121\u3044\u5834\u5408\u306FRSS\u6982\u8981\u306E\u307F\u3092\u4E8B\u5B9F\u6E90\u306B\u3059\u308B\uFF09\u3011
${sourceText || "\uFF08\u672C\u6587\u306F\u53D6\u5F97\u3067\u304D\u307E\u305B\u3093\u3067\u3057\u305F\u3002RSS\u6982\u8981\u3068\u30BF\u30A4\u30C8\u30EB\u3060\u3051\u3092\u4E8B\u5B9F\u6E90\u306B\u3057\u3066\u304F\u3060\u3055\u3044\uFF09"}

\u3010\u51FA\u529BJSON\u5F62\u5F0F\u3011
{
  "title": "\u8A18\u4E8B\u30BF\u30A4\u30C8\u30EB",
  "lead": "\u30EA\u30FC\u30C9\u6587",
  "content": [
    {"type": "heading", "level": 2, "text": "\u898B\u51FA\u3057"},
    {"type": "paragraph", "text": "\u672C\u6587"}
  ],
  "category": "AI",
  "sources": [{"title": "\u60C5\u5831\u6E90\u540D", "url": "\u5143\u8A18\u4E8BURL"}],
  "editorial_notes": "\u78BA\u8A8D\u304C\u5FC5\u8981\u306A\u60C5\u5831"
}`;
}
__name(buildPrompt, "buildPrompt");
function normalizeCategory(value) {
  const raw = String(value || "").trim();
  return CATEGORY_ALIASES[raw] || CATEGORY_ALIASES[raw.toLowerCase()] || "other";
}
__name(normalizeCategory, "normalizeCategory");
function cleanText(value, max) {
  return String(value == null ? "" : value).replace(/\s+/g, " ").trim().slice(0, max);
}
__name(cleanText, "cleanText");
function validateGeneratedArticle(parsed, item) {
  if (!parsed || typeof parsed !== "object") {
    throw makeError("invalid_json", "OpenRouter returned invalid JSON", 502);
  }
  if (parsed.status === "needs_review") {
    throw makeError("needs_review", cleanText(parsed.reason, 1e3) || "Source information is insufficient", 422, {
      editorialNotes: cleanText(parsed.reason, 1e3)
    });
  }
  const title = cleanText(parsed.title, 200);
  const lead = cleanText(parsed.lead, 600);
  if (title.length < 5) throw makeError("invalid_output", "Generated title is too short", 502);
  if (lead.length < 10) throw makeError("invalid_output", "Generated lead is too short", 502);
  const rawBlocks = Array.isArray(parsed.content) ? parsed.content : [];
  const blocks = [];
  for (const block of rawBlocks.slice(0, 60)) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "heading") {
      const text = cleanText(block.text, 200);
      if (text) blocks.push({ type: "heading", level: 2, text });
    } else if (block.type === "paragraph") {
      const text = String(block.text == null ? "" : block.text).trim().slice(0, 6e3);
      if (text) blocks.push({ type: "paragraph", text });
    }
  }
  if (blocks.length < 3) throw makeError("invalid_output", "Generated content has too few blocks", 502);
  if (!blocks.some((b) => b.type === "paragraph")) {
    throw makeError("invalid_output", "Generated content has no paragraphs", 502);
  }
  const category = normalizeCategory(parsed.category);
  const editorialNotes = cleanText(parsed.editorial_notes, 1e3);
  const sources = [{
    title: cleanText(item.source_name || item.source || "Original article", 120),
    url: item.source_url
  }];
  return {
    title,
    lead,
    content: blocks,
    category,
    sources,
    editorial_notes: editorialNotes
  };
}
__name(validateGeneratedArticle, "validateGeneratedArticle");
function blocksToMarkdown(blocks) {
  return blocks.map((b) => b.type === "heading" ? `## ${b.text}` : b.text).join("\n\n").trim();
}
__name(blocksToMarkdown, "blocksToMarkdown");
function makeThumbnailSvg(title, category, sourceName) {
  const palettes = {
    ai: ["#83C441", "#101114"],
    it: ["#6EAA35", "#17191D"],
    windows: ["#83C441", "#101114"],
    android: ["#A5D86A", "#17191D"],
    apple: ["#B8C4AE", "#101114"],
    web: ["#7FB03D", "#17191D"],
    programming: ["#83C441", "#202329"],
    other: ["#6EAA35", "#17191D"]
  };
  const [accent, bg] = palettes[category] || palettes.other;
  const safeTitle = String(title || "").replace(/[<>&"]/g, "").slice(0, 48);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="${bg}"/>
  <rect x="0" y="0" width="12" height="630" fill="${accent}"/>
  <rect x="74" y="74" width="86" height="6" fill="${accent}"/>
  <text x="74" y="150" font-family="Segoe UI, Arial, sans-serif" font-size="34" font-weight="700" letter-spacing="8" fill="${accent}">INFOLD</text>
  <text x="74" y="300" font-family="Segoe UI, Arial, sans-serif" font-size="64" font-weight="700" fill="#F5F5F5">${safeTitle}</text>
  <text x="74" y="540" font-family="Segoe UI, Arial, sans-serif" font-size="26" fill="#A5A8AE">${String(sourceName || "").replace(/[<>&"]/g, "").slice(0, 40)}</text>
</svg>`;
  const bytes = new TextEncoder().encode(svg);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return `data:image/svg+xml;base64,${btoa(binary)}`;
}
__name(makeThumbnailSvg, "makeThumbnailSvg");
function parseJsonResponse(text) {
  const cleaned = String(text || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  try {
    return JSON.parse(cleaned);
  } catch (_) {
  }
  const first = cleaned.indexOf("{");
  const last = cleaned.lastIndexOf("}");
  if (first === -1 || last === -1 || last <= first) {
    throw makeError("invalid_json", "OpenRouter returned invalid JSON", 502);
  }
  try {
    return JSON.parse(cleaned.slice(first, last + 1));
  } catch (_) {
    throw makeError("invalid_json", "OpenRouter returned invalid JSON", 502);
  }
}
__name(parseJsonResponse, "parseJsonResponse");
async function callOpenRouter(env, model, item, sourceText, apiKey = "") {
  const body = {
    model,
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: buildPrompt(item, sourceText) }
    ],
    temperature: 0.35,
    max_tokens: 6e3,
    response_format: { type: "json_object" }
  };
  const doRequest = /* @__PURE__ */ __name(async (withResponseFormat) => {
    const payload = { ...body };
    if (!withResponseFormat) delete payload.response_format;
    return fetch(OPENROUTER_CHAT_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://infold.f5.si",
        "X-Title": "INFOLD"
      },
      body: JSON.stringify(payload)
    });
  }, "doRequest");
  let resp = await doRequest(true);
  if (resp.status === 400) {
    resp = await doRequest(false);
  }
  const raw = await resp.text().catch(() => "");
  if (resp.status === 429) {
    const retryAfter = resp.headers.get("retry-after") || "";
    throw makeError("rate_limited", "OpenRouter rate limit reached", 429, { retryAfter });
  }
  if (!resp.ok) {
    throw makeError(
      "upstream_error",
      `OpenRouter API failed: HTTP ${resp.status} ${raw.slice(0, 300)}`,
      resp.status === 401 ? 502 : 502
    );
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch (_) {
    throw makeError("invalid_json", "OpenRouter returned a non-JSON response", 502);
  }
  const choice = data && Array.isArray(data.choices) ? data.choices[0] : null;
  const text = choice && choice.message ? choice.message.content : "";
  if (!text) throw makeError("empty_response", "OpenRouter returned an empty response", 502);
  const usage = data.usage || {};
  return {
    parsed: parseJsonResponse(text),
    usage: {
      prompt: Number(usage.prompt_tokens) || 0,
      completion: Number(usage.completion_tokens) || 0
    },
    rawModel: data.model || model
  };
}
__name(callOpenRouter, "callOpenRouter");
async function countToday(env) {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS c FROM ai_generations WHERE created_date = ?"
  ).bind(jstDateStr()).first();
  return Number(row?.c) || 0;
}
__name(countToday, "countToday");
async function insertGeneration(env, data) {
  const res = await env.DB.prepare(
    `INSERT INTO ai_generations
       (news_item_id, source_url, source_name, model, status, title, lead,
        content_json, content_markdown, sources_json, editorial_notes, article_id,
        error, tokens_prompt, tokens_completion, created_date, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    data.newsItemId || null,
    String(data.sourceUrl || "").slice(0, 1e3),
    String(data.sourceName || "").slice(0, 120),
    String(data.model || "").slice(0, 200),
    data.status,
    String(data.title || "").slice(0, 200),
    String(data.lead || "").slice(0, 600),
    JSON.stringify(data.content || []),
    String(data.contentMarkdown || "").slice(0, 1e5),
    JSON.stringify(data.sources || []),
    String(data.editorialNotes || "").slice(0, 1e3),
    data.articleId || null,
    String(data.error || "").slice(0, 1e3) || null,
    Number(data.tokensPrompt) || 0,
    Number(data.tokensCompletion) || 0,
    jstDateStr(),
    nowISO(),
    nowISO()
  ).run();
  return Number(res.meta.last_row_id);
}
__name(insertGeneration, "insertGeneration");
async function markNewsStatus(env, newsItemId, status) {
  if (!newsItemId) return;
  await env.DB.prepare(
    "UPDATE ai_news_items SET status = ?, updated_at = ? WHERE id = ?"
  ).bind(status, nowISO(), newsItemId).run().catch(() => {
  });
}
__name(markNewsStatus, "markNewsStatus");
async function generateFromNewsItem(env, newsItemId, options = {}) {
  const config = await getConfig(env);
  if (!config.configured) throw makeError("not_configured", "OpenRouter API key is not configured", 503);
  if (!config.enabled && !options.ignoreEnabled) {
    throw makeError("disabled", "OpenRouter article generation is disabled", 409);
  }
  if (!config.freeModel) throw makeError("free_model_required", "Only :free models are allowed", 409);
  const item = await getNewsItem(env, newsItemId);
  if (!item) throw makeError("not_found", "News item not found", 404);
  if (!options.force) {
    const existing = await env.DB.prepare(
      `SELECT id, article_id, status FROM ai_generations
       WHERE news_item_id = ? AND status IN ('draft', 'published')
       ORDER BY id DESC LIMIT 1`
    ).bind(item.id).first();
    if (existing) {
      return {
        ok: true,
        duplicate: true,
        generationId: existing.id,
        articleId: existing.article_id,
        status: existing.status
      };
    }
  }
  if (!options.skipLimit) {
    const used = await countToday(env);
    if (used >= config.dailyLimit) {
      throw makeError("daily_limit_reached", `Daily AI generation limit (${config.dailyLimit}) reached`, 429);
    }
  }
  const modelCheck = await checkOpenRouterModel(env, config.model, config.apiKey);
  if (!modelCheck.ok) {
    throw makeError(modelCheck.error, modelCheck.message || "Free model is not available", 503);
  }
  let sourceText = String(item.raw_content || "").trim();
  if (sourceText.length < 180) {
    sourceText = await fetchSourceText(item.source_url);
  }
  try {
    const result = await callOpenRouter(env, config.model, item, sourceText, config.apiKey);
    const article = validateGeneratedArticle(result.parsed, item);
    const markdown = blocksToMarkdown(article.content);
    const autoPublish = options.autoPublish !== void 0 ? !!options.autoPublish : config.autoPublish;
    const thumbnail = item.image_url || makeThumbnailSvg(article.title, article.category, item.source_name);
    const publishedAt = autoPublish ? nowISO() : null;
    const insert = await env.DB.prepare(
      `INSERT INTO articles
         (title, description, content, thumbnail, category, status, featured,
          source_url, source_name, published_at, is_automated, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
    ).bind(
      article.title,
      article.lead,
      markdown,
      thumbnail,
      article.category,
      autoPublish ? "published" : "draft",
      autoPublish ? 1 : 0,
      item.source_url,
      item.source_name || "",
      publishedAt,
      nowISO(),
      nowISO()
    ).run();
    const articleId = Number(insert.meta.last_row_id);
    const generationId = await insertGeneration(env, {
      newsItemId: item.id,
      sourceUrl: item.source_url,
      sourceName: item.source_name,
      model: config.model,
      status: autoPublish ? "published" : "draft",
      title: article.title,
      lead: article.lead,
      content: article.content,
      contentMarkdown: markdown,
      sources: article.sources,
      editorialNotes: article.editorial_notes,
      articleId,
      tokensPrompt: result.usage.prompt,
      tokensCompletion: result.usage.completion
    });
    await markNewsStatus(env, item.id, "generated");
    if (autoPublish) {
      await notifyArticlePublished(env, articleId).catch(() => {
      });
    }
    return {
      ok: true,
      generationId,
      articleId,
      status: autoPublish ? "published" : "draft",
      title: article.title,
      editorialNotes: article.editorial_notes
    };
  } catch (err) {
    const code = err && err.code ? err.code : "generation_failed";
    const message = String(err && err.message || err).slice(0, 1e3);
    await insertGeneration(env, {
      newsItemId: item.id,
      sourceUrl: item.source_url,
      sourceName: item.source_name,
      model: config.model,
      status: code === "needs_review" ? "needs_review" : "failed",
      title: "",
      lead: "",
      content: [],
      contentMarkdown: "",
      sources: [],
      editorialNotes: err && err.editorialNotes ? err.editorialNotes : "",
      error: message
    }).catch(() => {
    });
    await markNewsStatus(env, item.id, code === "needs_review" ? "skipped" : "failed");
    throw err instanceof OpenRouterError ? err : makeError(code, message, 502);
  }
}
__name(generateFromNewsItem, "generateFromNewsItem");
async function generateDailyArticle(env) {
  const config = await getConfig(env);
  if (!config.configured) throw makeError("not_configured", "OpenRouter API key is not configured", 503);
  if (!config.enabled) throw makeError("disabled", "OpenRouter article generation is disabled", 409);
  if (!config.autoGenerate) throw makeError("auto_generate_disabled", "OpenRouter auto generation is disabled", 409);
  await syncNewsItems(env);
  const candidates = await listGoogleNewsCandidates(env, 6);
  if (!candidates.length) throw makeError("no_candidate", "No unused news candidate found", 409);
  let lastErr = null;
  for (const item of candidates) {
    try {
      return await generateFromNewsItem(env, item.id, { autoPublish: config.autoPublish });
    } catch (err) {
      lastErr = err;
      if ([
        "rate_limited",
        "daily_limit_reached",
        "not_configured",
        "free_model_required",
        "model_unavailable",
        "not_free_model",
        "connection_failed",
        "disabled",
        "auto_generate_disabled"
      ].includes(err && err.code)) {
        throw err;
      }
    }
  }
  throw lastErr || makeError("generation_failed", "All AI generation candidates failed", 502);
}
__name(generateDailyArticle, "generateDailyArticle");
async function listGenerations(env, limit = 50) {
  const rows = await env.DB.prepare(
    `SELECT id, news_item_id, source_url, source_name, model, status, title, lead,
            editorial_notes, article_id, error, tokens_prompt, tokens_completion,
            created_date, created_at, updated_at
     FROM ai_generations ORDER BY id DESC LIMIT ?`
  ).bind(clampInt(limit, 1, 100, 50)).all();
  return rows.results || [];
}
__name(listGenerations, "listGenerations");
async function testOpenRouter(env, modelOverride, apiKeyOverride) {
  const config = await getConfig(env);
  const apiKey = String(apiKeyOverride || "").trim() || config.apiKey;
  if (!apiKey) {
    return { ok: false, error: "not_configured", message: "OpenRouter API key is not configured" };
  }
  const model = String(modelOverride || config.model).trim();
  const check = await checkOpenRouterModel(env, model, apiKey);
  if (!check.ok) return check;
  try {
    const resp = await fetch(OPENROUTER_CHAT_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://infold.f5.si",
        "X-Title": "INFOLD"
      },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: 'Return exactly this JSON and nothing else: {"ok":true}' }],
        temperature: 0,
        // Reasoning models spend completion tokens on thinking first, so a
        // tiny budget returns an empty message. Keep this generous.
        max_tokens: 512
      })
    });
    if (resp.status === 429) {
      return { ok: true, model: check.model, name: check.name, warning: "rate_limited" };
    }
    const raw = await resp.text().catch(() => "");
    if (!resp.ok) {
      return { ok: false, error: "connection_failed", message: `HTTP ${resp.status} ${raw.replace(/\s+/g, " ").slice(0, 200)}` };
    }
    let data = null;
    try {
      data = JSON.parse(raw);
    } catch (_) {
      data = null;
    }
    const choice = data && Array.isArray(data.choices) ? data.choices[0] : null;
    const content = choice && choice.message ? choice.message.content : "";
    if (!content) {
      const finish = choice && choice.finish_reason || "unknown";
      return {
        ok: false,
        error: "empty_response",
        message: `HTTP 200 but the model returned no text (finish_reason: ${finish})`
      };
    }
    return { ok: true, model: check.model, name: check.name, free: true };
  } catch (err) {
    return { ok: false, error: "connection_failed", message: String(err && err.message || err).slice(0, 300) };
  }
}
__name(testOpenRouter, "testOpenRouter");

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

// worker/src/reader-auth.js
var READER_COOKIE = "infold_reader_session";
var READER_SESSION_DAYS = 30;
function readerCookieHeader(token, secure) {
  const parts = [
    `${READER_COOKIE}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${READER_SESSION_DAYS * 86400}`
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}
__name(readerCookieHeader, "readerCookieHeader");
function clearReaderCookieHeader() {
  return `${READER_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}
__name(clearReaderCookieHeader, "clearReaderCookieHeader");
async function createReaderSession(env, readerId) {
  const token = randomToken();
  const hash = await sha256hex(token);
  const expiresAt = new Date(Date.now() + READER_SESSION_DAYS * 864e5).toISOString();
  await env.DB.prepare(
    "INSERT INTO reader_sessions (id, reader_id, token_hash, expires_at) VALUES (?, ?, ?, ?)"
  ).bind(crypto.randomUUID(), readerId, hash, expiresAt).run();
  return token;
}
__name(createReaderSession, "createReaderSession");
async function deleteReaderSession(env, token) {
  if (!token) return;
  const hash = await sha256hex(token);
  await env.DB.prepare("DELETE FROM reader_sessions WHERE token_hash = ?").bind(hash).run();
}
__name(deleteReaderSession, "deleteReaderSession");
async function getSessionReader(env, request) {
  const token = readCookie(request, READER_COOKIE);
  if (!token) return null;
  const hash = await sha256hex(token);
  const row = await env.DB.prepare(
    `SELECT r.id, r.email, r.name, s.expires_at AS expires_at
     FROM reader_sessions s JOIN readers r ON r.id = s.reader_id
     WHERE s.token_hash = ?`
  ).bind(hash).first();
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    await env.DB.prepare("DELETE FROM reader_sessions WHERE token_hash = ?").bind(hash).run();
    return null;
  }
  return { id: row.id, email: row.email, name: row.name };
}
__name(getSessionReader, "getSessionReader");
var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
async function registerReader(env, request) {
  const body = await readBodyJson(request);
  const email = String(body?.email || "").trim().toLowerCase();
  const password = String(body?.password || "");
  const name = String(body?.name || "").trim().slice(0, 50);
  if (!EMAIL_RE.test(email)) return json({ error: "invalid_email" }, 400);
  if (password.length < 8) return json({ error: "password_too_short" }, 400);
  const passwordHash = await hashPassword(password);
  try {
    const res = await env.DB.prepare(
      "INSERT INTO readers (email, password_hash, name) VALUES (?, ?, ?)"
    ).bind(email, passwordHash, name).run();
    const id = Number(res.meta.last_row_id);
    const token = await createReaderSession(env, id);
    return json({ ok: true, user: { id, email, name } }, 201, {
      "Set-Cookie": readerCookieHeader(token, isSecureRequest(request))
    });
  } catch (_) {
    return json({ error: "email_taken" }, 409);
  }
}
__name(registerReader, "registerReader");
async function loginReader(env, request) {
  const body = await readBodyJson(request);
  const email = String(body?.email || "").trim().toLowerCase();
  const password = String(body?.password || "");
  if (!email || !password) return json({ error: "invalid_request" }, 400);
  const row = await env.DB.prepare(
    "SELECT id, email, name, password_hash FROM readers WHERE email = ?"
  ).bind(email).first();
  if (!row || !await verifyPassword(password, row.password_hash)) {
    return json({ error: "invalid_credentials" }, 401);
  }
  const token = await createReaderSession(env, row.id);
  return json({ ok: true, user: { id: row.id, email: row.email, name: row.name } }, 200, {
    "Set-Cookie": readerCookieHeader(token, isSecureRequest(request))
  });
}
__name(loginReader, "loginReader");
async function logoutReader(env, request) {
  const token = readCookie(request, READER_COOKIE);
  await deleteReaderSession(env, token);
  return json({ ok: true }, 200, { "Set-Cookie": clearReaderCookieHeader() });
}
__name(logoutReader, "logoutReader");
async function meReader(env, request) {
  const reader = await getSessionReader(env, request);
  return json({ user: reader });
}
__name(meReader, "meReader");

// worker/src/points.js
var CLAIM_INTERVAL_MS = 3 * 60 * 60 * 1e3;
var AD_FREE_PLANS = [
  { points: 10, durationHours: 6, durationLabel: "6h" },
  { points: 30, durationHours: 24, durationLabel: "24h" },
  { points: 70, durationHours: 168, durationLabel: "7d" }
];
async function getBalance(env, userId) {
  const row = await env.POINTS.prepare("SELECT points FROM point_balances WHERE user_id = ?").bind(userId).first();
  return row ? Number(row.points) : 0;
}
__name(getBalance, "getBalance");
async function awardArticlePoints(env, reader, articleId) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const article = await env.DB.prepare("SELECT id FROM articles WHERE id = ? AND status = ?").bind(articleId, "published").first();
  if (!article) return { awarded: false, error: "not_found" };
  const cutoff = new Date(Date.now() - CLAIM_INTERVAL_MS).toISOString();
  const claim = await env.POINTS.prepare(
    `INSERT INTO article_point_claims (user_id, article_id, last_claimed_at)
     VALUES (?, ?, ?)
     ON CONFLICT(user_id, article_id) DO UPDATE SET last_claimed_at = excluded.last_claimed_at
     WHERE article_point_claims.last_claimed_at <= ?`
  ).bind(reader.id, articleId, now, cutoff).run();
  if (claim.meta.changes === 0) {
    const prev = await env.POINTS.prepare(
      "SELECT last_claimed_at FROM article_point_claims WHERE user_id = ? AND article_id = ?"
    ).bind(reader.id, articleId).first();
    const next = prev && prev.last_claimed_at ? new Date(new Date(prev.last_claimed_at).getTime() + CLAIM_INTERVAL_MS).toISOString() : null;
    return { awarded: false, nextAvailableAt: next };
  }
  await env.POINTS.batch([
    env.POINTS.prepare(
      `INSERT INTO point_history (user_id, amount, type, article_id, reason, created_at)
       VALUES (?, 1, 'read', ?, 'article_read', ?)`
    ).bind(reader.id, articleId, now),
    env.POINTS.prepare(
      `INSERT INTO point_balances (user_id, points, updated_at) VALUES (?, 1, ?)
       ON CONFLICT(user_id) DO UPDATE SET points = points + 1, updated_at = excluded.updated_at`
    ).bind(reader.id, now)
  ]);
  return { awarded: true, points: await getBalance(env, reader.id) };
}
__name(awardArticlePoints, "awardArticlePoints");
async function spendPointsForAdFree(env, reader, planPoints) {
  const plan = AD_FREE_PLANS.find((p) => p.points === planPoints);
  if (!plan) return { ok: false, error: "invalid_plan" };
  const now = /* @__PURE__ */ new Date();
  const nowIso = now.toISOString();
  const expiresIso = new Date(now.getTime() + plan.durationHours * 3600 * 1e3).toISOString();
  const durationSeconds = plan.durationHours * 3600;
  const spend = await env.POINTS.prepare(
    `UPDATE point_balances SET points = points - ?, updated_at = ?
     WHERE user_id = ? AND points >= ?`
  ).bind(plan.points, nowIso, reader.id, plan.points).run();
  if (spend.meta.changes === 0) {
    return { ok: false, error: "insufficient_points", points: await getBalance(env, reader.id) };
  }
  await env.POINTS.batch([
    env.POINTS.prepare(
      `INSERT INTO point_history (user_id, amount, type, article_id, reason, created_at)
       VALUES (?, ?, 'ad_free', NULL, 'ad_free_plan', ?)`
    ).bind(reader.id, -plan.points, nowIso),
    env.POINTS.prepare(
      `INSERT INTO ad_free_periods (user_id, started_at, expires_at, points_spent, duration, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).bind(reader.id, nowIso, expiresIso, plan.points, durationSeconds, nowIso)
  ]);
  return { ok: true, plan: plan.points, expiresAt: expiresIso, points: await getBalance(env, reader.id) };
}
__name(spendPointsForAdFree, "spendPointsForAdFree");
async function getAdFreeStatus(env, userId) {
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const row = await env.POINTS.prepare(
    "SELECT MAX(expires_at) AS expires_at FROM ad_free_periods WHERE user_id = ? AND expires_at > ?"
  ).bind(userId, now).first();
  const expiresAt = row && row.expires_at ? row.expires_at : null;
  if (!expiresAt) return { active: false };
  const remainingMs = new Date(expiresAt).getTime() - Date.now();
  return { active: true, expiresAt, remainingSeconds: Math.max(0, Math.floor(remainingMs / 1e3)) };
}
__name(getAdFreeStatus, "getAdFreeStatus");
async function getPointHistory(env, userId, limit = 50) {
  const rows = await env.POINTS.prepare(
    `SELECT id, amount, type, article_id, reason, created_at
     FROM point_history WHERE user_id = ? ORDER BY id DESC LIMIT ?`
  ).bind(userId, limit).all();
  return rows.results || [];
}
__name(getPointHistory, "getPointHistory");
async function getPointsSummary(env, reader) {
  const [balance, adFree] = await Promise.all([
    getBalance(env, reader.id),
    getAdFreeStatus(env, reader.id)
  ]);
  return { points: balance, adFree, plans: AD_FREE_PLANS };
}
__name(getPointsSummary, "getPointsSummary");
async function requireReader(env, request) {
  const reader = await getSessionReader(env, request);
  if (!reader) return { reader: null, response: json({ error: "unauthorized", message: "Login required" }, 401) };
  return { reader, response: null };
}
__name(requireReader, "requireReader");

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
