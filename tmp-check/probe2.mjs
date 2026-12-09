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
await go('/admin/ai');
const out = await ev(`(() => {
  const info = (sel) => { const el = document.querySelector(sel); if (!el) return null; const b = el.getBoundingClientRect(); const c = getComputedStyle(el); return { box: [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)], bg: c.backgroundColor, bgImg: c.backgroundImage.slice(0,40), pad: c.padding, border: c.borderTopWidth + ' ' + c.borderTopColor, display: c.display, radius: c.borderRadius, backdrop: c.backdropFilter }; };
  const panels = [...document.querySelectorAll('.admin-content .panel')].map((el) => { const b = el.getBoundingClientRect(); return [Math.round(b.y), Math.round(b.height)]; });
  return {
    html: info('html'), body: info('body'), app: info('#app'), layout: info('.admin-layout'), side: info('.admin-side'), content: info('.admin-content'),
    panels, panel: info('.admin-content .panel'), panelHead: info('.panel-head'), workspace: info('.ai-workspace'),
    summary: info('.ai-summary'), toggles: info('.ai-toggles'), switchUi: info('.ai-toggles .switch-ui'),
    footer: info('.site-footer'),
  };
})()`);
console.log(JSON.stringify(out, null, 1));
ws.close(); process.exit(0);
