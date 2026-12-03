import 'dotenv/config';
import { decryptDatabaseBackup } from '../services/encryptedDatabaseBackup.js';

const [encryptedPath, outputPath] = process.argv.slice(2);
if (!encryptedPath || !outputPath) {
  console.error('Usage: BACKUP_ENCRYPTION_KEY=... npm run backup:decrypt -- <backup.db.enc> <restored.db>');
  process.exitCode = 2;
} else {
  try {
    const restoredPath = await decryptDatabaseBackup({ inputPath: encryptedPath, outputPath });
    console.log(`Authenticated SQLite backup restored to: ${restoredPath}`);
  } catch (error) {
    console.error(`Backup restore failed: ${error.message}`);
    process.exitCode = 1;
  }
}
