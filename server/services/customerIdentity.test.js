/**
 * customer Identity (test)
 *
 * Server-side service used by more than one route module.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { decryptNin, encryptNin } from './customerIdentity.js';

test('encrypted NIN values can be decrypted only with their authenticated record and configured key', () => {
  const previousKey = process.env.NIN_ENCRYPTION_KEY;
  process.env.NIN_ENCRYPTION_KEY = randomBytes(32).toString('base64');
  try {
    const encrypted = encryptNin('012-345 67890');
    const record = {
      nin_ciphertext: encrypted.ciphertext,
      nin_iv: encrypted.iv,
      nin_auth_tag: encrypted.authTag
    };
    assert.equal(decryptNin(record), '01234567890');

    const tamperedRecord = { ...record, nin_ciphertext: `${record.nin_ciphertext.slice(0, -4)}AAAA` };
    assert.throws(() => decryptNin(tamperedRecord));

    process.env.NIN_ENCRYPTION_KEY = '';
    assert.throws(() => decryptNin(record), /NIN_ENCRYPTION_KEY/);
  } finally {
    if (previousKey === undefined) delete process.env.NIN_ENCRYPTION_KEY;
    else process.env.NIN_ENCRYPTION_KEY = previousKey;
  }
});
