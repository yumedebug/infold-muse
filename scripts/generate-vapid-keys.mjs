// ============================================================
// INFOLD News - VAPID key pair generator (Web Push)
//
// Creates the P-256 key pair used to sign Web Push messages and prints
// the two Worker secrets. Nothing is written to disk (no local key or
// log files), so copy the values straight into `wrangler secret put`.
//
//   npm run vapid:generate
//   wrangler secret put VAPID_PUBLIC_KEY    # 65-byte raw public key, base64url
//   wrangler secret put VAPID_PRIVATE_KEY   # 32-byte raw private key, base64url
//   wrangler secret put VAPID_SUBJECT       # optional, e.g. mailto:you@example.com
// ============================================================

import { webcrypto } from 'node:crypto';

const { subtle } = webcrypto;
const b64url = (bytes) => Buffer.from(bytes).toString('base64url');

const keyPair = await subtle.generateKey(
  { name: 'ECDSA', namedCurve: 'P-256' },
  true,
  ['sign', 'verify']
);

// Raw uncompressed point (0x04 || X || Y) - the format PushManager expects
const publicKey = new Uint8Array(await subtle.exportKey('raw', keyPair.publicKey));
const privateJwk = await subtle.exportKey('jwk', keyPair.privateKey);
const privateKey = Buffer.from(privateJwk.d, 'base64url');

if (publicKey.length !== 65 || privateKey.length !== 32) {
  console.error('Unexpected key size; aborting.');
  process.exit(1);
}

console.log('');
console.log('VAPID credentials generated. Set them as Worker secrets:');
console.log('');
console.log('  wrangler secret put VAPID_PUBLIC_KEY');
console.log(`  # ${b64url(publicKey)}`);
console.log('');
console.log('  wrangler secret put VAPID_PRIVATE_KEY');
console.log(`  # ${b64url(privateKey)}`);
console.log('');
console.log('  wrangler secret put VAPID_SUBJECT');
console.log('  # mailto:you@example.com  (or https://infold.amula.me/)');
console.log('');
console.log('Keep the private key secret. Replacing the pair invalidates existing subscriptions.');
