// Dry-run scan for mojibake in published articles via public API.
// Usage: node scripts/scan-mojibake.mjs [baseUrl]
// Prints count + article ids only; never writes to DB.
const base = (process.argv[2] || 'https://infold.f5.si').replace(/\/$/, '');
const bad = /[\uFFFD\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const hits = [];
for (let page = 1; page <= 20; page++) {
  const res = await fetch(`${base}/api/articles?limit=50&page=${page}`);
  if (!res.ok) break;
  const data = await res.json();
  const rows = data.articles || [];
  if (!rows.length) break;
  for (const a of rows) {
    if (bad.test(`${a.title || ''}${a.description || ''}`)) hits.push(a.id);
  }
  if (rows.length < 50) break;
}
console.log(JSON.stringify({ scanned_base: base, mojibake_count: hits.length, article_ids: hits }));
