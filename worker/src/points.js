// ============================================================
// INFOLD News - points engine
//
// Uses the dedicated INFOLD_POINTS D1 (binding POINTS). user_id
// refers to readers.id in the news D1. The server is the source
// of truth for balances, claim times and ad-free expiry; client
// clocks are never trusted.
//
// Rules:
//   - Reading an article awards +1 point, at most once per 3 hours
//     per user per article ("1ユーザー × 1記事につき、3時間に1回、1ポイント").
//   - The only benefit is a temporary ad-free period:
//       10 POINT -> 6 hours
//       30 POINT -> 24 hours
//       70 POINT -> 7 days
// ============================================================

import { json } from './util.js';
import { getSessionReader } from './reader-auth.js';

const CLAIM_INTERVAL_MS = 3 * 60 * 60 * 1000; // 3 hours

export const AD_FREE_PLANS = [
  { points: 10, durationHours: 6, durationLabel: '6h' },
  { points: 30, durationHours: 24, durationLabel: '24h' },
  { points: 70, durationHours: 168, durationLabel: '7d' },
];

// Purchased points (Stripe). 1 POINT = 1 JPY at the base rate; larger
// packs carry a bonus. Purchased points expire 180 days after purchase
// (keeps them outside the prepaid-payment-instruments regime, which
// exempts instruments usable only within 6 months of issuance).
// Earned points never expire and live in point_balances as before.
export const POINT_PACKS = [
  { id: 'p100', points: 100, priceJpy: 100 },
  { id: 'p550', points: 550, priceJpy: 500 },
  { id: 'p1200', points: 1200, priceJpy: 1000 },
];
export const PURCHASED_EXPIRY_DAYS = 180;

let lotsTableReady = false;
async function ensureLotsTable(env) {
  if (lotsTableReady) return;
  await env.POINTS.prepare(
    `CREATE TABLE IF NOT EXISTS point_lots (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       user_id INTEGER NOT NULL,
       points_remaining INTEGER NOT NULL,
       expires_at TEXT NOT NULL,
       stripe_session_id TEXT UNIQUE,
       created_at TEXT NOT NULL
     )`
  ).run();
  lotsTableReady = true;
}

/** Unexpired purchased-point balance + nearest expiry. */
export async function getPurchasedBalance(env, userId) {
  await ensureLotsTable(env);
  const now = new Date().toISOString();
  const row = await env.POINTS.prepare(
    `SELECT COALESCE(SUM(points_remaining), 0) AS total, MIN(expires_at) AS nearest
     FROM point_lots WHERE user_id = ? AND points_remaining > 0 AND expires_at > ?`
  ).bind(userId, now).first();
  return {
    points: row ? Number(row.total) : 0,
    nearestExpiresAt: row && row.total > 0 ? row.nearest : null,
  };
}

/**
 * Grant purchased points from a completed Stripe Checkout session.
 * Idempotent: the session id is UNIQUE, so webhook retries grant once.
 */
export async function grantPurchasedPoints(env, { sessionId, readerId, points }) {
  await ensureLotsTable(env);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + PURCHASED_EXPIRY_DAYS * 24 * 3600 * 1000).toISOString();
  const insert = await env.POINTS.prepare(
    `INSERT OR IGNORE INTO point_lots (user_id, points_remaining, expires_at, stripe_session_id, created_at)
     VALUES (?, ?, ?, ?, ?)`
  ).bind(readerId, points, expiresAt, sessionId, now.toISOString()).run();
  if (insert.meta.changes === 0) return { granted: false, duplicate: true };
  await env.POINTS.prepare(
    `INSERT INTO point_history (user_id, amount, type, article_id, reason, created_at)
     VALUES (?, ?, 'purchase', NULL, 'stripe_purchase', ?)`
  ).bind(readerId, points, now.toISOString()).run();
  return { granted: true, expiresAt };
}

async function getBalance(env, userId) {
  const row = await env.POINTS.prepare('SELECT points FROM point_balances WHERE user_id = ?')
    .bind(userId).first();
  return row ? Number(row.points) : 0;
}

/**
 * Award +1 point for finishing an article (30s + 80% scroll are measured
 * client-side; here we enforce login + the 3-hour per-article window).
 * Returns { awarded, points?, nextAvailableAt? }.
 */
export async function awardArticlePoints(env, reader, articleId) {
  const now = new Date().toISOString();

  const article = await env.DB.prepare('SELECT id FROM articles WHERE id = ? AND status = ?')
    .bind(articleId, 'published').first();
  if (!article) return { awarded: false, error: 'not_found' };

  // Atomic claim (compare-and-swap): the UPDATE branch only succeeds when the
  // previous claim is older than the 3-hour window, so concurrent requests
  // (multi-tab, reload, API spam) can never double-award.
  const cutoff = new Date(Date.now() - CLAIM_INTERVAL_MS).toISOString();
  const claim = await env.POINTS.prepare(
    `INSERT INTO article_point_claims (user_id, article_id, last_claimed_at)
     VALUES (?, ?, ?)
     ON CONFLICT(user_id, article_id) DO UPDATE SET last_claimed_at = excluded.last_claimed_at
     WHERE article_point_claims.last_claimed_at <= ?`
  ).bind(reader.id, articleId, now, cutoff).run();

  if (claim.meta.changes === 0) {
    const prev = await env.POINTS.prepare(
      'SELECT last_claimed_at FROM article_point_claims WHERE user_id = ? AND article_id = ?'
    ).bind(reader.id, articleId).first();
    const next = prev && prev.last_claimed_at
      ? new Date(new Date(prev.last_claimed_at).getTime() + CLAIM_INTERVAL_MS).toISOString()
      : null;
    return { awarded: false, nextAvailableAt: next };
  }

  await env.POINTS.batch([
    env.POINTS.prepare(
      `INSERT INTO point_history (user_id, amount, type, article_id, reason, created_at)
       VALUES (?, 1, 'read', ?, 'article_read', ?)`
    ).bind(reader.id, articleId, now),
    env.POINTS.prepare(
      `INSERT INTO point_balances (user_id, points, updated_at) VALUES (?, 1, ?)
       ON CONFLICT(user_id) DO UPDATE SET points = points + 1, updated_at = excluded.updated_at`
    ).bind(reader.id, now),
  ]);

  return { awarded: true, points: await getTotalBalance(env, reader.id) };
}

/**
 * Spend points on a temporary ad-free period.
 * planPoints must be one of AD_FREE_PLANS' points values.
 */
export async function spendPointsForAdFree(env, reader, planPoints) {
  const plan = AD_FREE_PLANS.find((p) => p.points === planPoints);
  if (!plan) return { ok: false, error: 'invalid_plan' };

  const now = new Date();
  const nowIso = now.toISOString();
  const expiresIso = new Date(now.getTime() + plan.durationHours * 3600 * 1000).toISOString();
  const durationSeconds = plan.durationHours * 3600;

  // Spend purchased lots first (nearest expiry first, so nothing the
  // user paid for goes to waste), then the earned balance.
  await ensureLotsTable(env);
  const [earned, purchased] = await Promise.all([
    getBalance(env, reader.id),
    getPurchasedBalance(env, reader.id),
  ]);
  if (earned + purchased.points < plan.points) {
    return { ok: false, error: 'insufficient_points', points: earned + purchased.points };
  }
  let remaining = plan.points;
  if (purchased.points > 0) {
    const lots = await env.POINTS.prepare(
      `SELECT id, points_remaining FROM point_lots
       WHERE user_id = ? AND points_remaining > 0 AND expires_at > ?
       ORDER BY expires_at ASC, id ASC`
    ).bind(reader.id, nowIso).all();
    for (const lot of lots.results || []) {
      if (remaining <= 0) break;
      const take = Math.min(remaining, Number(lot.points_remaining));
      const upd = await env.POINTS.prepare(
        `UPDATE point_lots SET points_remaining = points_remaining - ?
         WHERE id = ? AND points_remaining >= ?`
      ).bind(take, lot.id, take).run();
      if (upd.meta.changes > 0) remaining -= take;
    }
  }
  if (remaining > 0) {
    // Atomic spend of the earned balance: only succeeds when it covers
    // the rest, so concurrent requests can never double-spend.
    const spend = await env.POINTS.prepare(
      `UPDATE point_balances SET points = points - ?, updated_at = ?
       WHERE user_id = ? AND points >= ?`
    ).bind(remaining, nowIso, reader.id, remaining).run();
    if (spend.meta.changes === 0) {
      return { ok: false, error: 'insufficient_points', points: await getTotalBalance(env, reader.id) };
    }
  }

  await env.POINTS.batch([
    env.POINTS.prepare(
      `INSERT INTO point_history (user_id, amount, type, article_id, reason, created_at)
       VALUES (?, ?, 'ad_free', NULL, 'ad_free_plan', ?)`
    ).bind(reader.id, -plan.points, nowIso),
    env.POINTS.prepare(
      `INSERT INTO ad_free_periods (user_id, started_at, expires_at, points_spent, duration, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).bind(reader.id, nowIso, expiresIso, plan.points, durationSeconds, nowIso),
  ]);

  return { ok: true, plan: plan.points, expiresAt: expiresIso, points: await getTotalBalance(env, reader.id) };
}

/** Current ad-free status (server-side expires_at is the source of truth). */
export async function getAdFreeStatus(env, userId) {
  const now = new Date().toISOString();
  const row = await env.POINTS.prepare(
    'SELECT MAX(expires_at) AS expires_at FROM ad_free_periods WHERE user_id = ? AND expires_at > ?'
  ).bind(userId, now).first();
  const expiresAt = row && row.expires_at ? row.expires_at : null;
  if (!expiresAt) return { active: false };
  const remainingMs = new Date(expiresAt).getTime() - Date.now();
  return { active: true, expiresAt, remainingSeconds: Math.max(0, Math.floor(remainingMs / 1000)) };
}

export async function getPointHistory(env, userId, limit = 50) {
  const rows = await env.POINTS.prepare(
    `SELECT id, amount, type, article_id, reason, created_at
     FROM point_history WHERE user_id = ? ORDER BY id DESC LIMIT ?`
  ).bind(userId, limit).all();
  return rows.results || [];
}

async function getTotalBalance(env, userId) {
  const [earned, purchased] = await Promise.all([
    getBalance(env, userId),
    getPurchasedBalance(env, userId),
  ]);
  return earned + purchased.points;
}

/** Everything the /api/points page needs in one call. */
export async function getPointsSummary(env, reader) {
  const [earned, purchased, adFree] = await Promise.all([
    getBalance(env, reader.id),
    getPurchasedBalance(env, reader.id),
    getAdFreeStatus(env, reader.id),
  ]);
  return {
    points: earned + purchased.points,
    earnedPoints: earned,
    purchasedPoints: purchased.points,
    purchasedExpiresAt: purchased.nearestExpiresAt,
    adFree,
    plans: AD_FREE_PLANS,
    // Billing unpublished by default (see billing.js): no packs, no card.
    billingEnabled: env.BILLING_ENABLED === 'true',
    billingConfigured: /^sk_(test|live)_/.test(String(env.STRIPE_SECRET_KEY || ''))
      && /^whsec_/.test(String(env.STRIPE_WEBHOOK_SECRET || '')),
    packs: env.BILLING_ENABLED === 'true'
      && /^sk_(test|live)_/.test(String(env.STRIPE_SECRET_KEY || ''))
      && /^whsec_/.test(String(env.STRIPE_WEBHOOK_SECRET || ''))
      ? POINT_PACKS : [],
  };
}

/** Gate: requires a logged-in reader (401 otherwise). */
export async function requireReader(env, request) {
  const reader = await getSessionReader(env, request);
  if (!reader) return { reader: null, response: json({ error: 'unauthorized', message: 'Login required' }, 401) };
  return { reader, response: null };
}

// ---- redeem codes (campaigns: 1 week ad-free) ----
let codesTableReady = false;
async function ensureCodesTable(env) {
  if (codesTableReady) return;
  await env.POINTS.prepare(
    `CREATE TABLE IF NOT EXISTS redeem_codes (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       code TEXT NOT NULL UNIQUE,
       duration_days INTEGER NOT NULL DEFAULT 7,
       used_by INTEGER,
       used_at TEXT,
       created_at TEXT NOT NULL
     )`
  ).run();
  codesTableReady = true;
}

function randomCode() {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const body = Array.from(bytes, (b) => chars[b % chars.length]).join('');
  return 'INFOLD-' + body.slice(0, 4) + '-' + body.slice(4);
}

export async function createRedeemCodes(env, count, durationDays) {
  await ensureCodesTable(env);
  const now = new Date().toISOString();
  const codes = [];
  for (let i = 0; i < count; i++) {
    for (let attempt = 0; attempt < 10; attempt++) {
      const code = randomCode();
      try {
        await env.POINTS.prepare(
          'INSERT INTO redeem_codes (code, duration_days, created_at) VALUES (?, ?, ?)'
        ).bind(code, durationDays, now).run();
        codes.push(code);
        break;
      } catch (_) { /* unique collision: retry */ }
    }
  }
  return codes;
}

export async function listRedeemCodes(env) {
  await ensureCodesTable(env);
  const rows = await env.POINTS.prepare(
    'SELECT code, duration_days, used_by, used_at, created_at FROM redeem_codes ORDER BY id DESC LIMIT 100'
  ).all();
  return rows.results || [];
}

export async function redeemCode(env, reader, rawCode) {
  await ensureCodesTable(env);
  const code = String(rawCode || '').trim().toUpperCase();
  if (!code) return { error: 'code_required' };
  const now = new Date();
  const nowIso = now.toISOString();
  const claim = await env.POINTS.prepare(
    'UPDATE redeem_codes SET used_by = ?, used_at = ? WHERE code = ? AND used_by IS NULL'
  ).bind(reader.id, nowIso, code).run();
  if (!claim.meta || claim.meta.changes === 0) return { error: 'invalid_code' };
  const row = await env.POINTS.prepare(
    'SELECT duration_days FROM redeem_codes WHERE code = ?'
  ).bind(code).first();
  const days = row && row.duration_days ? row.duration_days : 7;
  const current = await getAdFreeStatus(env, reader.id);
  const base = current.active && current.expiresAt ? new Date(current.expiresAt) : now;
  const expires = new Date(base.getTime() + days * 24 * 60 * 60 * 1000);
  await env.POINTS.prepare(
    `INSERT INTO ad_free_periods (user_id, started_at, expires_at, points_spent, duration, created_at)
     VALUES (?, ?, ?, 0, ?, ?)`
  ).bind(reader.id, nowIso, expires.toISOString(), days * 24 * 60 * 60, nowIso).run();
  return { ok: true, durationDays: days, expiresAt: expires.toISOString() };
}
