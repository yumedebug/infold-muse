/* ============================================================
   INFOLD Service Worker
   ------------------------------------------------------------
   ニュースサイトは常に最新が命。方針は「オンライン優先」:
   - ページ遷移（ナビゲーション）: ネットワーク優先。
     失敗時はキャッシュ済みのアプリシェル（index.html）を返す。
   - 静的アセット（アイコン・manifest 等）: キャッシュ優先 +
     バックグラウンドで更新（stale-while-revalidate）。
   - /api/* は一切キャッシュせず、ネットワークのみに任せる。
     オフライン時はアプリ側の「接続エラー」表示がそのまま機能する。
   ------------------------------------------------------------
   ※ 公開ファイル（index.html やアイコン等）を差し替えたら、
   この CACHE_NAME のバージョン番号を上げて古いキャッシュを無効化する。
   ============================================================ */

const CACHE_NAME = 'infold-shell-v18';
const ARTICLE_CACHE = 'infold-articles-v2';
const ARTICLE_CACHE_LIMIT = 30; // distinct articles (page + API share one slot)
const LIST_CACHE_LIMIT = 10; // /api/articles list variants
const SHELL_URLS = ['/', '/manifest.json', '/icons/icon-192.png', '/icons/icon-512.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_URLS))
      // シェルの一部が取得できなくてもインストールを止めない
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME && k !== ARTICLE_CACHE).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

function isCacheableArticleApi(url) {
  return url.pathname === '/api/articles' || /^\/api\/articles\/\d+$/.test(url.pathname);
}
function isNeverCache(url) {
  return url.pathname === '/admin' || url.pathname.startsWith('/admin/') ||
    url.pathname.startsWith('/api/admin/') || url.pathname.startsWith('/api/auth/') ||
    url.pathname.startsWith('/api/reader/') || url.pathname.startsWith('/api/billing/') ||
    url.pathname.startsWith('/api/points/') || url.pathname === '/account' ||
    url.pathname === '/points';
}
/* Cache keys() order is insertion order, and put() on an existing key
   does not reliably move it to the end. Delete first so a re-read
   article becomes the newest entry and trimArticleCache evicts it last. */
async function putAndTouch(cache, req, res) {
  await cache.delete(req).catch(() => {});
  await cache.put(req, res);
}
/* Offline hit: re-store the cached copy so reading it again also
   refreshes its eviction priority. Best effort; never blocks serving. */
async function touchCached(cacheName, req, cached) {
  try {
    const cache = await caches.open(cacheName);
    await putAndTouch(cache, req, cached.clone());
    if (cacheName === ARTICLE_CACHE) await trimArticleCache(cache);
  } catch (_) { /* priority refresh is optional */ }
}
async function trimArticleCache(cache) {
  const keys = await cache.keys();
  // Group article page + detail API by article id so one article
  // occupies one slot; list variants get their own small budget.
  const byArticle = new Map(); const listKeys = [];
  for (const req of keys) {
    let u; try { u = new URL(req.url); } catch (_) { continue; }
    const m = u.pathname.match(/^\/(?:article|api\/articles)\/(\d+)$/);
    if (m) {
      if (!byArticle.has(m[1])) byArticle.set(m[1], []);
      byArticle.get(m[1]).push(req);
    } else if (u.pathname === '/api/articles') listKeys.push(req);
  }
  const articleIds = [...byArticle.keys()];
  for (const id of articleIds.slice(0, Math.max(0, articleIds.length - ARTICLE_CACHE_LIMIT))) {
    for (const req of byArticle.get(id)) await cache.delete(req);
  }
  for (const req of listKeys.slice(0, Math.max(0, listKeys.length - LIST_CACHE_LIMIT))) {
    await cache.delete(req);
  }
}
function offlinePage() {
  const ja = String((self.navigator && self.navigator.language) || 'ja').toLowerCase().startsWith('ja');
  const title = ja ? 'オフラインです' : 'You are offline';
  const body = ja ? '接続が回復したら再読み込みしてください。保存済みの記事は一覧から開けます。'
    : 'Reconnect and reload. Saved articles remain available from the list.';
  return new Response('<!doctype html><html lang="' + (ja ? 'ja' : 'en') + '"><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>INFOLD</title>' +
    '<body style="font-family:sans-serif;background:#101114;color:#fff;padding:40px">' +
    '<h1>' + title + '</h1><p>' + body + '</p><p><a style="color:#83C441" href="/">INFOLD</a></p></body></html>',
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (isNeverCache(url)) return; // admin / auth / billing: network only

  // Article APIs: network-first, cache only as offline fallback.
  if (url.pathname.startsWith('/api/')) {
    if (!isCacheableArticleApi(url)) return;
    event.respondWith(
      fetch(req).then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(ARTICLE_CACHE).then(async (cache) => {
            await putAndTouch(cache, req, copy);
            await trimArticleCache(cache);
          }).catch(() => {});
        }
        return res;
      }).catch(async () => {
        const cached = await caches.match(req);
        if (cached) { touchCached(ARTICLE_CACHE, req, cached); return cached; }
        return new Response(
          JSON.stringify({ ok: false, error: 'offline' }),
          { status: 503, headers: { 'Content-Type': 'application/json' } });
      })
    );
    return;
  }

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).then((res) => {
        if (res && res.ok && (url.pathname === '/' || url.pathname.startsWith('/article/'))) {
          const copy = res.clone();
          const cacheName = url.pathname.startsWith('/article/') ? ARTICLE_CACHE : CACHE_NAME;
          caches.open(cacheName).then(async (cache) => {
            await putAndTouch(cache, req, copy);
            if (cacheName === ARTICLE_CACHE) await trimArticleCache(cache);
          }).catch(() => {});
        }
        return res;
      }).catch(async () => {
        const cached = await caches.match(req);
        if (cached) {
          if (url.pathname.startsWith('/article/')) touchCached(ARTICLE_CACHE, req, cached);
          return cached;
        }
        return (url.pathname === '/' ? caches.match('/') : null) || offlinePage();
      })
    );
    return;
  }

  // Static assets: stale-while-revalidate; never cache HTML as an asset.
  event.respondWith(
    caches.match(req).then((cached) => {
      const network = fetch(req).then((res) => {
        const type = (res && res.headers.get('content-type')) || '';
        if (res && res.ok && !type.includes('text/html')) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return res;
      }).catch(() => cached);
      return cached || network;
    })
  );
});

/* ============================================================
   Web Push（受信側）
   ------------------------------------------------------------
   既存の通知基盤（新着記事のお知らせ）と同じペイロード形式を受け取る:
     { notification: { title, body }, data: { article_id, click_action } }
   フラットな { title, body, url, article_id } も許容する。
   ペイロードが空でも既定文面で通知を出す。
   通知タップ時は該当記事（/article/:id）を開く。
   ============================================================ */

const PUSH_DEFAULT_TITLE = 'INFOLD';
const PUSH_DEFAULT_BODY = '新しい記事が公開されました';
const PUSH_ICON = '/icons/icon-192.png';

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (e) {
    try {
      payload = { body: event.data.text() };
    } catch (e2) {
      payload = {};
    }
  }
  if (!payload || typeof payload !== 'object') payload = {};

  const notification = payload.notification || {};
  const data = payload.data || {};

  const title = notification.title || payload.title || PUSH_DEFAULT_TITLE;
  const body = notification.body || payload.body || PUSH_DEFAULT_BODY;

  const articleId = data.article_id || payload.article_id || null;
  const url = data.url || payload.url || (articleId ? `/article/${articleId}` : '/');

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: PUSH_ICON,
      badge: PUSH_ICON,
      tag: articleId ? `article-${articleId}` : 'infold',
      renotify: false,
      data: { url, article_id: articleId },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const notifData = event.notification.data || {};
  let target = notifData.url || '/';
  try {
    const resolved = new URL(target, self.location.origin);
    target = resolved.origin === self.location.origin ? resolved.pathname + resolved.search + resolved.hash : '/';
  } catch (e) {
    target = '/';
  }

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clientList) => {
        for (const client of clientList) {
          if (new URL(client.url).origin !== self.location.origin) continue;
          // 既に開いているタブを再利用する（フォーカスして遷移）
          if ('navigate' in client) {
            return client.navigate(target).then((c) => (c || client).focus());
          }
          return client.focus();
        }
        if (self.clients.openWindow) return self.clients.openWindow(target);
        return undefined;
      })
  );
});
