/**
 * encrypted Database Backup
 *
 * Server-side service used by more than one route module.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import { logServerError } from '../utils/safeLogger.js';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmod, mkdir, open, readdir, rename, rm, stat, appendFile } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';


const MAGIC = Buffer.from('VOIXBK01');
const HEADER_LENGTH = MAGIC.length + 12;
const TAG_LENGTH = 16;
const BACKUP_FILENAME = /^voix-erp-(\d{4}-\d{2}-\d{2})\.db\.enc$/;

function getBackupKey() {
  const configured = String(process.env.BACKUP_ENCRYPTION_KEY || '').trim();
  if (!configured) throw new Error('BACKUP_ENCRYPTION_KEY is not configured.');
  const key = /^[a-f\d]{64}$/i.test(configured) ? Buffer.from(configured, 'hex') : Buffer.from(configured, 'base64');
  if (key.length !== 32) throw new Error('BACKUP_ENCRYPTION_KEY must be 32 bytes encoded as base64 or 64-character hex.');
  return key;
}

function utcDateStamp(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

function getRetentionDays(value = process.env.BACKUP_RETENTION_DAYS) {
  const parsed = Number.parseInt(value || '30', 10);
  return Number.isInteger(parsed) ? Math.min(Math.max(parsed, 1), 3650) : 30;
}

async function pruneBackups(directory, retentionDays, today = new Date()) {
  const entries = await readdir(directory, { withFileTypes: true });
  const todayUtc = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const cutoff = todayUtc - (retentionDays - 1) * 86400000;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const match = entry.name.match(BACKUP_FILENAME);
    if (!match) continue;
    const stamp = new Date(`${match[1]}T00:00:00.000Z`);
    if (Number.isNaN(stamp.getTime()) || stamp.toISOString().slice(0, 10) !== match[1]) continue;
    if (stamp.getTime() < cutoff) await rm(path.join(directory, entry.name), { force: true });
  }
}

export async function createEncryptedDatabaseBackup({
  backupDirectory = process.env.BACKUP_DIR,
  retentionDays = getRetentionDays(),
  date = new Date()
} = {}) {
  const directory = String(backupDirectory || '').trim();
  if (!directory) throw new Error('BACKUP_DIR is not configured.');
  const key = getBackupKey();
  const targetDirectory = path.resolve(directory);
  await mkdir(targetDirectory, { recursive: true, mode: 0o700 });

  const stamp = utcDateStamp(date);
  const finalPath = path.join(targetDirectory, `voix-erp-${stamp}.db.enc`);
  try {
    await stat(finalPath);
    return { path: finalPath, already_exists: true };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const suffix = randomBytes(8).toString('hex');
  const snapshotPath = path.join(targetDirectory, `.voix-erp-${stamp}-${suffix}.db.tmp`);
  const encryptedPath = path.join(targetDirectory, `.voix-erp-${stamp}-${suffix}.enc.tmp`);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  try {
    const { default: db } = await import('../db.js');
    await db.backup(snapshotPath);
    await chmod(snapshotPath, 0o600);
    const outputHeader = await open(encryptedPath, 'wx', 0o600);
    try {
      await outputHeader.write(Buffer.concat([MAGIC, iv]));
    } finally {
      await outputHeader.close();
    }
    await pipeline(
      createReadStream(snapshotPath),
      cipher,
      createWriteStream(encryptedPath, { flags: 'a', mode: 0o600 })
    );
    await appendFile(encryptedPath, cipher.getAuthTag(), { mode: 0o600 });
    await rename(encryptedPath, finalPath);
    await pruneBackups(targetDirectory, getRetentionDays(retentionDays), date);
    return { path: finalPath, already_exists: false };
  } catch (error) {
    await rm(encryptedPath, { force: true }).catch(() => {});
    throw error;
  } finally {
    await rm(snapshotPath, { force: true }).catch(() => {});
    await rm(encryptedPath, { force: true }).catch(() => {});
  }
}

export async function decryptDatabaseBackup({ inputPath, outputPath } = {}) {
  const source = path.resolve(String(inputPath || ''));
  const destination = path.resolve(String(outputPath || ''));
  if (!inputPath || !outputPath) throw new Error('Both an encrypted backup path and output SQLite path are required.');
  if (source === destination) throw new Error('The encrypted backup and output paths must be different.');
  const key = getBackupKey();
  const input = await open(source, 'r');
  let outputStarted = false;
  try {
    const info = await input.stat();
    if (info.size < HEADER_LENGTH + TAG_LENGTH) throw new Error('Encrypted backup file is incomplete.');
    const header = Buffer.alloc(HEADER_LENGTH);
    const tag = Buffer.alloc(TAG_LENGTH);
    await input.read(header, 0, HEADER_LENGTH, 0);
    await input.read(tag, 0, TAG_LENGTH, info.size - TAG_LENGTH);
    if (!header.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('Encrypted backup format is not recognized.');

    const iv = header.subarray(MAGIC.length, HEADER_LENGTH);
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    await mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
    const outputHandle = await open(destination, 'wx', 0o600);
    outputStarted = true;
    await pipeline(
      createReadStream(source, { start: HEADER_LENGTH, end: info.size - TAG_LENGTH - 1 }),
      decipher,
      outputHandle.createWriteStream()
    );
    await chmod(destination, 0o600);
    return destination;
  } catch (error) {
    if (outputStarted) await rm(destination, { force: true }).catch(() => {});
    if (error.code === 'EEXIST') throw new Error('The output path already exists; choose a new file name.');
    if (error.code === 'ERR_OSSL_EVP_BAD_DECRYPT' || /unable to authenticate/i.test(error.message || '')) {
      throw new Error('Backup authentication failed. Check BACKUP_ENCRYPTION_KEY and backup integrity.');
    }
    throw error;
  } finally {
    await input.close();
  }
}

let backupTimer = null;
let backupInProgress = null;

export function startEncryptedDatabaseBackupScheduler({ now = () => new Date() } = {}) {
  const directory = String(process.env.BACKUP_DIR || '').trim();
  if (!directory || !process.env.BACKUP_ENCRYPTION_KEY) return null;
  if (backupTimer) return backupTimer;

  const runDailyBackup = async () => {
    const date = now();
    if (backupInProgress) return backupInProgress;
    backupInProgress = createEncryptedDatabaseBackup({ backupDirectory: directory, date })
      .then((result) => {
        if (!result.already_exists) {
          console.log(`Encrypted SQLite backup created: ${path.basename(result.path)}`);
        }
        return result;
      })
      .catch((error) => {
        logServerError('encrypted_sqlite_backup_failed', error);
        return null;
      })
      .finally(() => { backupInProgress = null; });
    return backupInProgress;
  };

  void runDailyBackup();
  backupTimer = setInterval(() => { void runDailyBackup(); }, 24 * 60 * 60 * 1000);
  backupTimer.unref?.();
  return backupTimer;
}

