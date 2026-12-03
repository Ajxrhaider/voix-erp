import { createCipheriv, randomBytes } from 'node:crypto';

function getNinEncryptionKey() {
  const configured = String(process.env.NIN_ENCRYPTION_KEY || '').trim();
  if (!configured) throw new Error('NIN_ENCRYPTION_KEY is not configured.');
  let key;
  if (/^[a-f\d]{64}$/i.test(configured)) key = Buffer.from(configured, 'hex');
  else key = Buffer.from(configured, 'base64');
  if (key.length !== 32) throw new Error('NIN_ENCRYPTION_KEY must be a 32-byte base64 value or 64-character hex value.');
  return key;
}

export function isNinEncryptionConfigured() {
  try {
    getNinEncryptionKey();
    return true;
  } catch {
    return false;
  }
}

export function normalizeNin(value) {
  return String(value || '').replace(/[\s-]/g, '');
}

export function maskNin(value) {
  const normalized = normalizeNin(value);
  if (!/^\d{11}$/.test(normalized)) return null;
  return `*******${normalized.slice(-4)}`;
}

export function encryptNin(value) {
  const nin = normalizeNin(value);
  if (!/^\d{11}$/.test(nin)) throw new Error('NIN must contain exactly 11 digits.');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', getNinEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(nin, 'utf8'), cipher.final()]);
  return {
    ciphertext: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    authTag: cipher.getAuthTag().toString('base64'),
    last4: nin.slice(-4)
  };
}
