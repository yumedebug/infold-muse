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

const CACHE_NAME = 'infold-shell-v5';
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
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // API は常にネットワークへ（キャッシュしない）。
  // 失敗した場合はブラウザのネットワークエラーとしてアプリ側の
  // オフラインバナー / エラー表示に任せる。
  if (url.pathname.startsWith('/api/')) return;

  // ページ遷移: ネットワーク優先、失敗時はキャッシュしたシェルへ
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches
              .open(CACHE_NAME)
              .then((cache) => cache.put(req, copy))
              .catch(() => {});
          }
          return res;
        })
        .catch(() =>
          caches.match(req).then((cached) => cached || caches.match('/'))
        )
    );
    return;
  }

  // 静的アセット: キャッシュ優先 + バックグラウンド更新
  // 注意: SPAフォールバックは存在しないアセットパスにも200でHTMLを返す。
  // それをアイコン等のURLでキャッシュすると mask-image が透明になるため、
  // HTML応答は静的アセットとしてキャッシュしない。
  event.respondWith(
    caches.match(req).then((cached) => {
      const network = fetch(req)
        .then((res) => {
          const type = (res && res.headers.get('content-type')) || '';
          if (res && res.ok && !type.includes('text/html')) {
            const copy = res.clone();
            caches
              .open(CACHE_NAME)
              .then((cache) => cache.put(req, copy))
              .catch(() => {});
          }
          return res;
        })
        .catch(() => cached);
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
