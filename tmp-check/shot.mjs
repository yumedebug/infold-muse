import WebSocket from 'ws';
import fs from 'node:fs';

const BASE = 'http://127.0.0.1:9334';
const width = Number(process.env.W || 1440);
const outDir = 'tmp-check/shots';
fs.mkdirSync(outDir, { recursive: true });

const targets = [
  ['dashboard', '/admin'],
  ['articles', '/admin/articles'],
  ['articleNew', '/admin/articles/new'],
  ['categories', '/admin/categories'],
  ['ai', '/admin/ai'],
  ['settings', '/admin/settings'],
  ['automation', '/admin/automation'],
];

async function openPage() {
  const r = await fetch(BASE + '/json/new?about:blank', { method: 'PUT' });
  const t = await r.json();
  const ws = new WebSocket(t.webSocketDebuggerUrl, { perMessageDeflate: false });
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  let id = 0;
  const pending = new Map();
  const waiters = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
    } else if (msg.method) {
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].method === msg.method) { const w = waiters.splice(i, 1)[0]; w.resolve(msg.params); }
      }
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const mid = ++id;
    pending.set(mid, { resolve, reject });
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
  const waitEvent = (method) => new Promise((resolve) => waiters.push({ method, resolve }));
  return { send, waitEvent, close: () => ws.close() };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const page = await openPage();
await page.send('Page.enable');
await page.send('Runtime.enable');
await page.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });

async function go(path, settle = 1400) {
  const loaded = page.waitEvent('Page.loadEventFired');
  await page.send('Page.navigate', { url: 'http://127.0.0.1:8791' + path });
  await loaded;
  await sleep(settle);
}

async function evaluate(expression) {
  const r = await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  return r.result && r.result.value;
}

// login once
await go('/admin/login', 600);
const login = await evaluate(`(async () => {
  const r = await fetch('/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
    credentials: 'include',
    body: JSON.stringify({ email: 'local-admin@test.local', password: 'test-admin-pass-123' }),
  });
  return r.status + ' ' + (await r.text()).slice(0, 80);
})()`);
console.log('login:', login);

for (const [name, path] of targets) {
  await go(path);
  const h = await evaluate('document.documentElement.scrollHeight');
  await page.send('Emulation.setDeviceMetricsOverride', { width, height: Math.min(h, 4000), deviceScaleFactor: 1, mobile: false });
  await sleep(400);
  const shot = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(`${outDir}/${name}.png`, Buffer.from(shot.data, 'base64'));
  console.log(name, path, 'h=' + h);
  await page.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
}

page.close();
process.exit(0);
