/**
 * decrypt Database Backup
 *
 * Server entry points and SQLite schema/migration definitions.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import 'dotenv/config';
import { decryptDatabaseBackup } from '../services/encryptedDatabaseBackup.js';
import { logServerError } from '../utils/safeLogger.js';

const [encryptedPath, outputPath] = process.argv.slice(2);
if (!encryptedPath || !outputPath) {
  console.error('Usage: BACKUP_ENCRYPTION_KEY=... npm run backup:decrypt -- <backup.db.enc> <restored.db>');
  process.exitCode = 2;
} else {
  try {
    const restoredPath = await decryptDatabaseBackup({ inputPath: encryptedPath, outputPath });
    console.log(`Authenticated SQLite backup restored to: ${restoredPath}`);
  } catch (error) {
    logServerError('backup_restore_failed', error);
    console.error('Backup restore failed. Verify the key and input file, then retry.');
    process.exitCode = 1;
  }
}
