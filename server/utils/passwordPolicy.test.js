/**
 * password Policy (test)
 *
 * Server helper used by routes and services.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_BCRYPT_PASSWORD_BYTES, MIN_NEW_PASSWORD_LENGTH, validateNewPassword } from './passwordPolicy.js';

test('new passwords require at least twelve characters without imposing composition rules', () => {
  assert.equal(MIN_NEW_PASSWORD_LENGTH, 12);
  assert.equal(validateNewPassword('TwelveChars!'), null);
  assert.match(validateNewPassword('eleven-char'), /at least 12 characters/);
  assert.match(validateNewPassword(''), /Enter a new password/);
  assert.match(validateNewPassword(null), /Enter a new password/);
});

test('new passwords stay within bcrypt UTF-8 byte limits, including multibyte text', () => {
  assert.equal(MAX_BCRYPT_PASSWORD_BYTES, 72);
  assert.equal(validateNewPassword('😀'.repeat(18)), null);
  assert.match(validateNewPassword('😀'.repeat(19)), /72 UTF-8 bytes/);
  assert.match(validateNewPassword('x'.repeat(73)), /72 UTF-8 bytes/);
});
