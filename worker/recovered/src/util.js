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
