import { test } from 'node:test';
import assert from 'node:assert/strict';
import { candidateSourceBucket, isSecretSettingKey } from '../worker/src/index.js';

test('candidateSourceBucket maps known feeds', () => {
  assert.equal(candidateSourceBucket('GIGAZINE'), 'GIGAZINE');
  assert.equal(candidateSourceBucket('GIZMODO Japan'), 'GIZMODO');
  assert.equal(candidateSourceBucket('ITFIS'), 'ITFIS');
  assert.equal(candidateSourceBucket('OpenAI'), 'OpenAI');
  assert.equal(candidateSourceBucket('Google News'), 'Google News');
  assert.equal(candidateSourceBucket('Something'), 'other');
  assert.equal(candidateSourceBucket(''), 'other');
});

test('isSecretSettingKey excludes secrets from backup', () => {
  for (const k of ['openrouter_api_key','vapid_private_key','stripe_secret','admin_password','push_token','webhook_url'])
    assert.equal(isSecretSettingKey(k), true, k);
  for (const k of ['automation_enabled','site_name','openrouter_model','openrouter_daily_limit'])
    assert.equal(isSecretSettingKey(k), false, k);
});
