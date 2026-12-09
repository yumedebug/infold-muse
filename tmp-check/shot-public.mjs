import WebSocket from 'ws';
import fs from 'node:fs';

const BASE = 'http://127.0.0.1:9334';
const width = Number(process.env.W || 1440);
const outDir = 'tmp-check/shots';
fs.mkdirSync(outDir, { recursive: true });

const targets = [
  ['home', '/'],
  ['articles', '/articles'],
  ['article', '/article/1'],
  ['category', '/category/ai'],
  ['notifications', '/notifications'],
];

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
await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });

for (const [name, path] of targets) {
  const loaded = waitEvent('Page.loadEventFired');
  await send('Page.navigate', { url: 'http://127.0.0.1:8791' + path });
  await loaded;
  await sleep(1600);
  const h = await ev('document.documentElement.scrollHeight');
  await send('Emulation.setDeviceMetricsOverride', { width, height: Math.min(h, 4200), deviceScaleFactor: 1, mobile: false });
  await sleep(500);
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(`${outDir}/pub-${name}.png`, Buffer.from(shot.data, 'base64'));
  console.log(name, path, 'h=' + h);
  await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
}
ws.close(); process.exit(0);
