/**
 * password Policy
 *
 * Server helper used by routes and services.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
export const MIN_NEW_PASSWORD_LENGTH = 12;
// bcrypt considers at most 72 UTF-8 bytes, not 72 Unicode characters.
export const MAX_BCRYPT_PASSWORD_BYTES = 72;

export function validateNewPassword(password) {
  if (typeof password !== 'string' || password.length === 0) {
    return 'Enter a new password.';
  }
  if (Array.from(password).length < MIN_NEW_PASSWORD_LENGTH) {
    return `New passwords must contain at least ${MIN_NEW_PASSWORD_LENGTH} characters.`;
  }
  if (Buffer.byteLength(password, 'utf8') > MAX_BCRYPT_PASSWORD_BYTES) {
    return `New passwords must not exceed ${MAX_BCRYPT_PASSWORD_BYTES} UTF-8 bytes.`;
  }
  return null;
}
