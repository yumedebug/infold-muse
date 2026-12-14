// ============================================================
// INFOLD News - Stripe billing (POINT purchase)
//
// Flow: reader clicks a pack -> POST /api/billing/checkout creates a
// Stripe Checkout Session (ad-hoc price_data, so no dashboard product
// setup is needed) -> reader pays on Stripe's hosted page -> Stripe
// calls POST /api/billing/webhook -> checkout.session.completed grants
// purchased points as an expiring lot (see points.js).
//
// Required secrets (wrangler secret put):
//   STRIPE_SECRET_KEY      sk_test_... / sk_live_...
//   STRIPE_WEBHOOK_SECRET  whsec_...
// Without them the checkout endpoint returns 503 and nothing breaks.
//
// PUBLISHED SWITCH: billing is unpublished by default. It only goes
// live when the plain var BILLING_ENABLED is exactly "true"
// (wrangler.jsonc vars). While off, the /points purchase card is
// hidden and checkout returns 503 billing_disabled. The webhook stays
// active either way so an already-paid session still grants points.
// ============================================================

import { json } from './util.js';
import { POINT_PACKS, grantPurchasedPoints } from './points.js';

export function billingConfigured(env) {
  // Both secrets are required: without the webhook secret a paid session
  // could never grant points, so checkout must stay closed.
  return /^sk_(test|live)_/.test(String(env.STRIPE_SECRET_KEY || ''))
    && /^whsec_/.test(String(env.STRIPE_WEBHOOK_SECRET || ''));
}

/** Published switch. Default off; set BILLING_ENABLED="true" to publish. */
export function billingEnabled(env) {
  return env.BILLING_ENABLED === 'true';
}

/** Create a Checkout Session for a POINT pack; returns { url }. */
export async function createPointCheckout(env, reader, packId, origin) {
  if (!billingEnabled(env)) return { error: 'billing_disabled', status: 503 };
  const pack = POINT_PACKS.find((p) => p.id === packId);
  if (!pack) return { error: 'invalid_pack', status: 400 };
  if (!billingConfigured(env)) return { error: 'billing_not_configured', status: 503 };

  const form = new URLSearchParams({
    mode: 'payment',
    'line_items[0][quantity]': '1',
    'line_items[0][price_data][currency]': 'jpy',
    'line_items[0][price_data][unit_amount]': String(pack.priceJpy),
    'line_items[0][price_data][product_data][name]':
      `INFOLD POINT ${pack.points.toLocaleString()}ポイント`,
    'line_items[0][price_data][product_data][description]':
      '購入ポイントの有効期限は購入から180日です。',
    success_url: `${origin}/points?purchase=success`,
    cancel_url: `${origin}/points?purchase=cancel`,
    'metadata[reader_id]': String(reader.id),
    'metadata[points]': String(pack.points),
    'metadata[pack]': pack.id,
  });
  if (reader.email) form.set('customer_email', reader.email);

  const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: form,
  });
  const session = await res.json().catch(() => null);
  if (!res.ok || !session || !session.url) {
    return { error: 'stripe_error', status: 502 };
  }
  return { url: session.url };
}

/** Verify Stripe's `t=...,v1=...` signature header (HMAC-SHA256). */
export async function verifyStripeSignature(payload, header, secret, toleranceSec = 300) {
  if (!secret || !header) return false;
  let timestamp = null;
  const signatures = [];
  for (const part of header.split(',')) {
    const [k, v] = part.split('=', 2);
    if (k === 't') timestamp = Number(v);
    if (k === 'v1' && v) signatures.push(v);
  }
  if (!timestamp || signatures.length === 0) return false;
  if (Math.abs(Date.now() / 1000 - timestamp) > toleranceSec) return false;

  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  const mac = await crypto.subtle.sign(
    'HMAC', key, new TextEncoder().encode(`${timestamp}.${payload}`)
  );
  const expected = [...new Uint8Array(mac)]
    .map((b) => b.toString(16).padStart(2, '0')).join('');

  // Constant-time comparison against each candidate signature.
  return signatures.some((sig) => {
    if (sig.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < sig.length; i++) diff |= sig.charCodeAt(i) ^ expected.charCodeAt(i);
    return diff === 0;
  });
}

/**
 * Stripe webhook endpoint. No CSRF/session: authenticity comes from the
 * signature. Grants points only on checkout.session.completed with
 * payment_status=paid; grantPurchasedPoints is idempotent per session.
 */
export async function handleStripeWebhook(request, env) {
  const payload = await request.text();
  const ok = await verifyStripeSignature(
    payload, request.headers.get('stripe-signature'), env.STRIPE_WEBHOOK_SECRET
  );
  if (!ok) return json({ error: 'bad_signature' }, 400);

  let event;
  try { event = JSON.parse(payload); } catch { return json({ error: 'bad_payload' }, 400); }

  // Mode mismatch guard: a live event must never grant points while the
  // configured secret key is a test key (and vice versa).
  const keyMode = String(env.STRIPE_SECRET_KEY || '').startsWith('sk_live_') ? 'live'
    : String(env.STRIPE_SECRET_KEY || '').startsWith('sk_test_') ? 'test' : null;
  if (keyMode && typeof event.livemode === 'boolean'
      && event.livemode !== (keyMode === 'live')) {
    return json({ error: 'mode_mismatch' }, 400);
  }

  if (event.type === 'checkout.session.completed') {
    const s = event.data && event.data.object;
    if (s && s.payment_status === 'paid' && s.metadata) {
      const readerId = Number(s.metadata.reader_id);
      const points = Number(s.metadata.points);
      // Only grant amounts that match a real pack (metadata is ours, but
      // never trust it blindly).
      const pack = POINT_PACKS.find((p) => p.id === s.metadata.pack && p.points === points);
      if (readerId > 0 && pack) {
        await grantPurchasedPoints(env, {
          sessionId: s.id,
          readerId,
          points: pack.points,
        });
      }
    }
  }
  return json({ received: true });
}
