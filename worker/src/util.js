// ============================================================
// INFOLD News - shared helpers
//
// Originally lived in the deployed Worker bundle. Reconstructed from the
// production bundle (worker/recovered/src/util.js) as a normal ES module.
// ============================================================

/** JSON response helper */
export function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(normalizeTimestamps(data)), {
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

/**
 * Parse a stored timestamp as an absolute instant.
 * Worker writes use ISO 8601 with Z, but D1 datetime('now') defaults are
 * naive UTC strings ("2026-12-30 11:03:25"). A naive date-time is therefore
 * UTC here, never the viewer's local time and never JST wall-clock time.
 */
export function parseTimestamp(value) {
  if (value == null || value === '') return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === 'number') {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  let text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(text)) {
    text = text.replace(' ', 'T') + 'Z';
  }
  const d = new Date(text);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Normalize a stored timestamp to ISO 8601 UTC (with Z), or null. */
export function normalizeTimestamp(value) {
  const d = parseTimestamp(value);
  return d ? d.toISOString() : null;
}

/** Recursively normalize *_at timestamp fields in API payloads. */
export function normalizeTimestamps(value) {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (Array.isArray(value)) return value.map(normalizeTimestamps);
  if (!value || typeof value !== 'object') return value;
  // Only plain objects are rebuilt; other instances keep their own
  // JSON representation instead of being flattened to {}.
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const out = {};
  for (const [key, v] of Object.entries(value)) {
    out[key] = key.endsWith('_at') && typeof v === 'string'
      && !/^\d{4}-\d{2}-\d{2}$/.test(v.trim())
      ? (normalizeTimestamp(v) ?? v)
      : normalizeTimestamps(v);
  }
  return out;
}
