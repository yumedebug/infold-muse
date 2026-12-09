import WebSocket from 'ws';
const BASE = 'http://127.0.0.1:9334';
const t = await (await fetch(BASE + '/json/new?about:blank', { method: 'PUT' })).json();
const ws = new WebSocket(t.webSocketDebuggerUrl, { perMessageDeflate: false });
await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
let id = 0; const pending = new Map(); const waiters = [];
ws.on('message', (raw) => { const m = JSON.parse(raw.toString()); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); } else if (m.method) for (let i = waiters.length - 1; i >= 0; i--) if (waiters[i].method === m.method) waiters.splice(i, 1)[0].resolve(m.params); });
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
  const pt = (x, y) => document.elementsFromPoint(x, y).slice(0, 8).map((el) => {
    const c = getComputedStyle(el);
    return el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + '.' + (el.className && typeof el.className === 'string' ? el.className.split(' ').slice(0, 2).join('.') : '') + ' bg=' + c.backgroundColor + ' img=' + (c.backgroundImage === 'none' ? '-' : 'yes') + ' op=' + c.opacity;
  });
  return { left: pt(50, 700), content: pt(600, 1600), right: pt(1380, 700), above: pt(700, 100) };
})()`);
console.log(JSON.stringify(out, null, 1));
ws.close(); process.exit(0);
