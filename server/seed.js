/**
 * seed
 *
 * Server entry points and SQLite schema/migration definitions.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import db from './db.js';
import { logServerError, logServerInfo } from './utils/safeLogger.js';

// Schema setup and first-admin bootstrap are owned by db.js. This legacy entry
// point only checks the initialized database; it must not insert a second account.
try {
  db.prepare('SELECT 1 AS ok').get();
  logServerInfo('database_initialization_managed_by_db_module');
} catch (error) {
  logServerError('database_initialization_check_failed', error);
  process.exitCode = 1;
} finally {
  db.close();
}
