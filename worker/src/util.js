// ============================================================
// INFOLD News - shared helpers
//
// Originally lived in the deployed Worker bundle. Reconstructed from the
// production bundle (worker/recovered/src/util.js) as a normal ES module.
// ============================================================

/** JSON response helper */
export function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders },
  });
}

const pad = (n) => String(n).padStart(2, '0');

/**
 * "Now" expressed in Asia/Tokyo as a Date whose local getters (getHours,
 * getDate, ...) return JST values. This mirrors the production bundle.
 */
export function jstNow() {
  return new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Tokyo' }));
}

/** Current JST date as YYYY-MM-DD (optional Date in jstNow() form). */
export function jstDateStr(d = jstNow()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Current JST date-time as "YYYY-MM-DD HH:mm:ss".
 * Not present in the recovered bundle, but importers (automation.js) expect it;
 * formatting follows jstDateStr / jstNow.
 */
export function jstDateTime(d = jstNow()) {
  return `${jstDateStr(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** UTC timestamp in ISO 8601 form. */
export function nowISO() {
  return new Date().toISOString();
}

/** URL-friendly slug (keeps kana / kanji / latin / digits). */
export function slugify(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9fff-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Parse an integer and clamp it into [min, max]; fall back to def. */
export function clampInt(v, min, max, def) {
  const n = parseInt(v, 10);
  if (Number.isNaN(n)) return def;
  return Math.min(max, Math.max(min, n));
}

/** Read a JSON request body, returning null instead of throwing. */
export function readBodyJson(request) {
  return request.json().catch(() => null);
}

/** True when the request reached us over HTTPS. */
export function isSecureRequest(request) {
  const url = new URL(request.url);
  return url.protocol === 'https:' || request.headers.get('x-forwarded-proto') === 'https';
}
