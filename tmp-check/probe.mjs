import WebSocket from 'ws';

const BASE = 'http://127.0.0.1:9334';
const t = await (await fetch(BASE + '/json/new?about:blank', { method: 'PUT' })).json();
const ws = new WebSocket(t.webSocketDebuggerUrl, { perMessageDeflate: false });
await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
let id = 0; const pending = new Map(); const waiters = [];
ws.on('message', (raw) => {
  const m = JSON.parse(raw.toString());
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); }
  else if (m.method) for (let i = waiters.length - 1; i >= 0; i--) if (waiters[i].method === m.method) waiters.splice(i, 1)[0].resolve(m.params);
});
const send = (method, params = {}) => new Promise((resolve, reject) => { const mid = ++id; pending.set(mid, { resolve, reject }); ws.send(JSON.stringify({ id: mid, method, params })); });
const waitEvent = (m) => new Promise((r) => waiters.push({ method: m, resolve: r }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ev = async (expr) => (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result.value;

await send('Page.enable'); await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
async function go(p) { const l = waitEvent('Page.loadEventFired'); await send('Page.navigate', { url: 'http://127.0.0.1:8791' + p }); await l; await sleep(1200); }

await go('/admin/login');
await ev(`fetch('/api/admin/login',{method:'POST',headers:{'Content-Type':'application/json','X-Requested-With':'XMLHttpRequest'},credentials:'include',body:JSON.stringify({email:'local-admin@test.local',password:'test-admin-pass-123'})}).then(r=>r.status)`);

await go('/admin/articles/new');
const probe = await ev(`(() => {
  const cs = (el) => el ? getComputedStyle(el) : null;
  const rect = (el) => el ? (r => [Math.round(r.x), Math.round(r.width)])(el.getBoundingClientRect()) : null;
  const form = document.querySelector('#article-form');
  const field = form.querySelector('.field');
  const label = field;
  const input = form.querySelector('input[name=title]');
  const fs = cs(form), fld = cs(field), inp = cs(input);
  const layout = document.querySelector('.admin-layout');
  const side = document.querySelector('.admin-side');
  const content = document.querySelector('.admin-content');
  const head = document.querySelector('.admin-head');
  const header = document.querySelector('.header-inner');
  const container = document.querySelector('.site-header .util-inner');
  return {
    form: { bg: fs.backgroundColor, pad: fs.padding, radius: fs.borderRadius, x: rect(form) },
    field: { gap: fld.gap, pad: fld.padding, margin: fld.margin, display: fld.display, x: rect(field) },
    input: { h: input.getBoundingClientRect().height, marginTop: cs(input).marginTop, x: rect(input) },
    labelHeight: field.getBoundingClientRect().height,
    labelRect: rect(field),
    inputRect: rect(input),
    layout: { pad: cs(layout).padding, x: rect(layout) },
    side: { x: rect(side), bg: cs(side).backgroundColor },
    content: { x: rect(content), pad: cs(content).padding },
    headX: rect(head),
    header: rect(header),
    util: rect(container),
    footerContainer: rect(document.querySelector('.site-footer .container')),
    bodyBg: cs(document.body).backgroundImage.slice(0, 60),
  };
})()`);
console.log(JSON.stringify(probe, null, 1));

await go('/admin/ai');
const ai = await ev(`(() => {
  const r = (s) => { const el = document.querySelector(s); if (!el) return null; const b = el.getBoundingClientRect(); const c = getComputedStyle(el); return { x: Math.round(b.x), w: Math.round(b.width), h: Math.round(b.height), bg: c.backgroundColor, pad: c.padding, mt: c.marginTop }; };
  return { stats: r('#ai-stats'), panel: r('.admin-content .panel'), aiGrid: r('.ai-config-grid'), news: r('.ai-workspace'), keyState: r('#ai-key-state'), test: r('#ai-test-result') };
})()`);
console.log('AI', JSON.stringify(ai, null, 1));
ws.close();
process.exit(0);
