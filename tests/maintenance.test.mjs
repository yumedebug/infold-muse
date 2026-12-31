// Maintenance mode (MAINTENANCE_MODE) regression tests.
// Reader pages + public APIs return the 503 修理中 page, while
// /healthz and /admin stay available.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/src/index.js';

const env = {
  MAINTENANCE_MODE: 'true',
  BILLING_ENABLED: 'false',
  DB: {
    prepare: () => ({
      first: async () => ({ latest: null, auto: null }),
    }),
  },
  ASSETS: {
    fetch: async () => new Response('<html>admin spa</html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    }),
  },
};

const get = (path) => worker.fetch(new Request(`https://infold.f5.si${path}`), env, {});

test('top page returns 503 maintenance page', async () => {
  const res = await get('/');
  assert.equal(res.status, 503);
  const body = await res.text();
  assert.ok(body.includes('修理中'));
  assert.ok(body.includes('INFOLD 3.0'));
  assert.ok(body.includes('#83C441'));
});

test('article and list pages return maintenance page', async () => {
  for (const path of ['/articles', '/article/123', '/search', '/points']) {
    const res = await get(path);
    assert.equal(res.status, 503, path);
    assert.ok((await res.text()).includes('修理中'), path);
  }
});

test('public API returns 503 JSON', async () => {
  const res = await get('/api/articles');
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.equal(body.error, 'maintenance');
});

test('healthz stays available', async () => {
  const res = await get('/healthz');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, 'ok');
  assert.equal(body.db, true);
});

test('admin page stays available', async () => {
  const res = await get('/admin');
  assert.equal(res.status, 200);
  assert.ok((await res.text()).includes('admin spa'));
});

test('maintenance off does not block the top page', async () => {
  const res = await worker.fetch(
    new Request('https://infold.f5.si/'),
    { ...env, MAINTENANCE_MODE: 'false' },
    {},
  );
  assert.equal(res.status, 200);
});
