// ============================================================
// INFOLD News - standard Web Push (VAPID / RFC 8291 / RFC 8188)
//
// Re-implementation of the lost worker/src/webpush.js. Uses WebCrypto only
// (no npm dependency):
//   - VAPID ES256 JWT            (RFC 8292)
//   - ECDH + HKDF key derivation (RFC 8291)
//   - AES-128-GCM / aes128gcm    (RFC 8188)
//
// Worker secrets (same format as scripts/generate-vapid-keys.mjs):
//   VAPID_PUBLIC_KEY   65-byte raw P-256 public key (base64url)
//   VAPID_PRIVATE_KEY  32-byte raw P-256 private key (base64url)
//   VAPID_SUBJECT      optional ("mailto:..." or "https://...")
//
// Storage: migrations/0005_web_push.sql
//   web_push_subscriptions (endpoint UNIQUE, p256dh, auth, ua)
//   web_push_notifications (article_id PRIMARY KEY) - dedupe
// ============================================================

import { json, readBodyJson, nowISO } from './util.js';
import { saveFollows, deleteFollows, loadFollows, articleMatchesFollows } from './features.js';

const PUSH_WINDOW_MS = 70 * 60 * 1000;
const RECORD_SIZE = 4096;
const VAPID_TTL_SECONDS = 12 * 60 * 60;
const DEFAULT_SUBJECT = 'mailto:noreply@infold.f5.si';

// ------------------------------------------------------------
// base64url helpers
// ------------------------------------------------------------

function b64urlToBytes(value) {
  const normalized = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '==='.slice((normalized.length + 3) % 4);
  const raw = atob(padded);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function bytesToB64url(value) {
  const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function concatBytes(...arrays) {
  const total = arrays.reduce((n, a) => n + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

// ------------------------------------------------------------
// VAPID
// ------------------------------------------------------------

function vapidConfigured(env) {
  return Boolean(
    String(env.VAPID_PUBLIC_KEY || '').trim() &&
    String(env.VAPID_PRIVATE_KEY || '').trim()
  );
}

async function importVapidPrivateKey(env) {
  const pub = b64urlToBytes(env.VAPID_PUBLIC_KEY);
  const priv = b64urlToBytes(env.VAPID_PRIVATE_KEY);
  if (pub.length !== 65 || priv.length !== 32) {
    throw new Error('Invalid VAPID key length');
  }
  const jwk = {
    kty: 'EC',
    crv: 'P-256',
    x: bytesToB64url(pub.subarray(1, 33)),
    y: bytesToB64url(pub.subarray(33, 65)),
    d: bytesToB64url(priv),
    ext: true,
  };
  return crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );
}

/** Build the AS256 VAPID Authorization header for one push endpoint. */
async function makeVapidHeaders(env, endpoint) {
  const audience = new URL(endpoint).origin;
  const now = Math.floor(Date.now() / 1000);
  const encoder = new TextEncoder();
  const header = bytesToB64url(encoder.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = bytesToB64url(encoder.encode(JSON.stringify({
    aud: audience,
    exp: now + VAPID_TTL_SECONDS,
    sub: String(env.VAPID_SUBJECT || DEFAULT_SUBJECT),
  })));
  const signingInput = `${header}.${claims}`;
  const signingKey = await importVapidPrivateKey(env);
  // WebCrypto ECDSA returns the raw r||s signature, which is what JWS ES256 wants.
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    signingKey,
    encoder.encode(signingInput)
  );
  const jwt = `${signingInput}.${bytesToB64url(signature)}`;
  return {
    Authorization: `vapid t=${jwt}, k=${String(env.VAPID_PUBLIC_KEY).trim()}`,
    TTL: String(VAPID_TTL_SECONDS),
    'Content-Encoding': 'aes128gcm',
    'Content-Type': 'application/octet-stream',
    Urgency: 'normal',
  };
}

// ------------------------------------------------------------
// Payload encryption (RFC 8291 / RFC 8188, aes128gcm)
// ------------------------------------------------------------

async function encryptPayload(p256dh, auth, payloadBytes) {
  const uaPublic = b64urlToBytes(p256dh);
  const authSecret = b64urlToBytes(auth);
  if (uaPublic.length !== 65) throw new Error('Invalid p256dh subscription key');
  if (authSecret.length !== 16) throw new Error('Invalid auth subscription secret');

  // Ephemeral ECDH key pair for this message.
  const ephemeral = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );
  const asPublic = new Uint8Array(
    await crypto.subtle.exportKey('raw', ephemeral.publicKey)
  );
  const uaPublicKey = await crypto.subtle.importKey(
    'raw',
    uaPublic,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
  const sharedSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'ECDH', public: uaPublicKey },
      ephemeral.privateKey,
      256
    )
  );

  const encoder = new TextEncoder();

  // IKM = HKDF(auth_secret, ecdh_secret, "WebPush: info\0" || ua_public || as_public, 32)
  const ikmKey = await crypto.subtle.importKey('raw', sharedSecret, 'HKDF', false, ['deriveBits']);
  const ikm = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: authSecret,
        info: concatBytes(encoder.encode('WebPush: info\x00'), uaPublic, asPublic),
      },
      ikmKey,
      256
    )
  );

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cekKey = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  const cek = await crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt,
      info: encoder.encode('Content-Encoding: aes128gcm\x00'),
    },
    cekKey,
    128
  );
  const nonce = await crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt,
      info: encoder.encode('Content-Encoding: nonce\x00'),
    },
    cekKey,
    96
  );

  const aesKey = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  // Last (and only) record: payload || 0x02 delimiter.
  const plaintext = concatBytes(payloadBytes, new Uint8Array([2]));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce, tagLength: 128 },
      aesKey,
      plaintext
    )
  );

  // aes128gcm header: salt(16) | rs(4, BE) | idlen(1) | keyid(app server public key)
  const header = new Uint8Array(16 + 4 + 1 + asPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE, false);
  header[20] = asPublic.length;
  header.set(asPublic, 21);

  return concatBytes(header, ciphertext);
}

/** Encrypt and POST one notification to one subscription. */
async function sendWebPush(env, subscription, article) {
  // Same shape the existing Android FCM path and html/sw.js push handler read.
  const payload = JSON.stringify({
    notification: {
      title: String(article.notifTitle || 'INFOLD').slice(0, 100),
      body: String(article.title || '新しい記事が公開されました').slice(0, 200),
    },
    data: {
      article_id: String(article.id || 0),
      click_action: article.url ? 'OPEN_URL' : 'OPEN_ARTICLE',
      url: article.url || '',
    },
  });
  const body = await encryptPayload(
    subscription.p256dh,
    subscription.auth,
    new TextEncoder().encode(payload)
  );
  const headers = await makeVapidHeaders(env, subscription.endpoint);
  const resp = await fetch(subscription.endpoint, { method: 'POST', headers, body });
  if (!resp.ok) {
    const err = new Error(`Web Push HTTP ${resp.status}`);
    err.status = resp.status;
    throw err;
  }
  return true;
}

/** Admin-only: send one test notification to a single subscription. */
export async function sendTestWebPush(env, endpoint) {
  if (!vapidConfigured(env)) return { ok: false, error: 'vapid_not_configured' };
  const sub = await env.DB.prepare(
    'SELECT endpoint, p256dh, auth FROM web_push_subscriptions WHERE endpoint = ?'
  ).bind(endpoint).first().catch(() => null);
  if (!sub) return { ok: false, error: 'subscription_not_found' };
  try {
    await sendWebPush(env, sub, { id: 0, title: 'INFOLD テスト通知です' });
    return { ok: true };
  } catch (err) {
    if (err && (err.status === 404 || err.status === 410)) {
      await deleteSubscription(env, endpoint);
    }
    return { ok: false, error: String((err && err.message) || err).slice(0, 200) };
  }
}

async function deleteSubscription(env, endpoint) {
  await env.DB.prepare('DELETE FROM web_push_subscriptions WHERE endpoint = ?')
    .bind(endpoint)
    .run()
    .catch(() => {});
}

// ------------------------------------------------------------
// HTTP handlers (called from worker/src/index.js)
// ------------------------------------------------------------

export function getWebPushPublicKey(env) {
  const publicKey = String(env.VAPID_PUBLIC_KEY || '').trim();
  return json({ publicKey });
}

export async function registerWebPushSubscription(request, env) {
  const body = await readBodyJson(request);
  const endpoint = String(body?.endpoint || '').trim();
  const keys = body && body.keys ? body.keys : {};
  const p256dh = String(keys.p256dh || '').trim();
  const auth = String(keys.auth || '').trim();
  if (!endpoint || endpoint.length > 2048 || !p256dh || !auth) {
    return json({ error: 'invalid_subscription' }, 400);
  }
  const ua = String(request.headers.get('user-agent') || '').slice(0, 300);
  const now = nowISO();
  await env.DB.prepare(
    `INSERT INTO web_push_subscriptions (endpoint, p256dh, auth, ua, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET
       p256dh = excluded.p256dh,
       auth = excluded.auth,
       ua = excluded.ua,
       updated_at = excluded.updated_at`
  ).bind(endpoint, p256dh, auth, ua, now, now).run();
  if (body && (body.keywords !== undefined || body.categories !== undefined)) {
    await saveFollows(env, 'web', endpoint, body).catch(() => {});
  }
  return json({ ok: true });
}

export async function unregisterWebPushSubscription(request, env) {
  const body = await readBodyJson(request);
  const endpoint = String(body?.endpoint || '').trim();
  if (!endpoint) return json({ ok: true });
  await deleteSubscription(env, endpoint);
  await deleteFollows(env, 'web', endpoint);
  return json({ ok: true });
}

/**
 * Cron entry: deliver published articles from the last 70 minutes that have
 * not been sent yet. Silently no-ops when VAPID / subscriptions are absent.
 */
export async function handleWebPushNotifications(env) {
  if (!vapidConfigured(env)) return { ok: false, reason: 'vapid not configured' };
  const cutoff = new Date(Date.now() - PUSH_WINDOW_MS).toISOString();
  const rows = await env.DB.prepare(
    `SELECT a.id, a.title, a.description, a.content, a.category, a.source_name FROM articles a
     WHERE a.status = 'published' AND a.published_at > ?
       AND NOT EXISTS (SELECT 1 FROM web_push_notifications p WHERE p.article_id = a.id)
     ORDER BY a.published_at ASC LIMIT 20`
  ).bind(cutoff).all();
  const articles = rows.results || [];
  if (!articles.length) return { ok: true, sent: 0 };

  const subs = await env.DB.prepare(
    'SELECT endpoint, p256dh, auth FROM web_push_subscriptions ORDER BY id DESC LIMIT 5000'
  ).all();
  const subscriptions = subs.results || [];
  const followsMap = await loadFollows(env, 'web', subscriptions.map((x) => x.endpoint));
  let sent = 0;
  for (const article of articles) {
    if (!subscriptions.length) break;
    const targets = subscriptions.filter((sub) => articleMatchesFollows(article, followsMap.get(sub.endpoint)));
    if (!targets.length) {
      // 全員フォロー外でも通知済みにして再送ループを防ぐ
      await env.DB.prepare(
        'INSERT OR IGNORE INTO web_push_notifications (article_id, sent_at) VALUES (?, ?)'
      ).bind(article.id, nowISO()).run();
      continue;
    }
    const results = await Promise.allSettled(
      targets.map((sub) =>
        sendWebPush(env, sub, article).catch(async (err) => {
          if (err && (err.status === 404 || err.status === 410)) {
            await deleteSubscription(env, sub.endpoint);
          }
          return null;
        })
      )
    );
    const okCount = results.filter(
      (r) => r.status === 'fulfilled' && r.value === true
    ).length;
    if (okCount > 0) {
      await env.DB.prepare(
        'INSERT OR IGNORE INTO web_push_notifications (article_id, sent_at) VALUES (?, ?)'
      ).bind(article.id, nowISO()).run();
      sent += 1;
    }
  }
  return { ok: true, sent };
}

/** Best-effort notification right after a single article is published. */
export async function notifyArticlePublishedWeb(env, articleId) {
  if (!vapidConfigured(env)) return;
  try {
    const row = await env.DB.prepare(
      `SELECT a.id, a.title, a.description, a.content, a.category, a.source_name FROM articles a
       WHERE a.id = ? AND a.status = 'published'
         AND NOT EXISTS (SELECT 1 FROM web_push_notifications p WHERE p.article_id = a.id)`
    ).bind(articleId).first();
    if (!row) return;

    const subs = await env.DB.prepare(
      'SELECT endpoint, p256dh, auth FROM web_push_subscriptions ORDER BY id DESC LIMIT 5000'
    ).all();
    const subscriptions = subs.results || [];
    if (!subscriptions.length) return;
    const followsMap = await loadFollows(env, 'web', subscriptions.map((x) => x.endpoint));
    const targets = subscriptions.filter((sub) => articleMatchesFollows(row, followsMap.get(sub.endpoint)));

    await Promise.allSettled(
      targets.map((sub) =>
        sendWebPush(env, sub, row).catch((err) => {
          if (err && (err.status === 404 || err.status === 410)) {
            return deleteSubscription(env, sub.endpoint);
          }
          return null;
        })
      )
    );
    await env.DB.prepare(
      'INSERT OR IGNORE INTO web_push_notifications (article_id, sent_at) VALUES (?, ?)'
    ).bind(articleId, nowISO()).run();
  } catch (err) {
    console.log(`[webpush] notifyArticlePublishedWeb failed: ${String((err && err.message) || err).slice(0, 300)}`);
  }
}

/** Admin-only: broadcast one notification to every subscription. */
export async function broadcastWebPush(env, { title, body, url }) {
  if (!vapidConfigured(env)) return { ok: false, error: 'vapid_not_configured' };
  const subs = await env.DB.prepare(
    'SELECT endpoint, p256dh, auth FROM web_push_subscriptions ORDER BY id DESC LIMIT 5000'
  ).all();
  const subscriptions = subs.results || [];
  let sent = 0, failed = 0, removed = 0;
  await Promise.allSettled(subscriptions.map(async (sub) => {
    try {
      await sendWebPush(env, sub, { id: 0, notifTitle: title, title: body, url });
      sent++;
    } catch (err) {
      failed++;
      if (err && (err.status === 404 || err.status === 410)) {
        await deleteSubscription(env, sub.endpoint);
        removed++;
      }
    }
  }));
  return { ok: true, total: subscriptions.length, sent, failed, removed };
}
