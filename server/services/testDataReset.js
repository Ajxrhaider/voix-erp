/**
 * test Data Reset
 *
 * Server-side service used by more than one route module.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import db from '../db.js';

const PRESERVED_TABLES = new Set(['users']);

function quoteIdentifier(identifier) {
  return `"${String(identifier).replace(/"/g, '""')}"`;
}

/**
 * Is the test-data wipe available on this server?
 *
 * It is ON by default and switched off explicitly, because the previous
 * opt-in rule meant the button in the IT Admin Center was permanently greyed
 * out on a hosted deployment: the API there runs with NODE_ENV=production and
 * nobody had set APP_ENV=testing plus ENABLE_TEST_DATA_RESET=true, so the
 * status endpoint answered `enabled: false` and the control could not be used
 * at all — even though the database was a free-tier test system.
 *
 * The wipe is still not an unguarded action. It requires a signed-in
 * Admin/Dev/Management/GM account, that account's *current* password re-checked
 * against the database, the exact typed phrase, and it revokes every session.
 * What is left to switch it off:
 *
 *   ENABLE_TEST_DATA_RESET=false  (or 0 / off)  - explicit kill switch
 *   APP_ENV=production                          - explicit production label
 *
 * NODE_ENV=production alone does NOT disable it: that is the default on the
 * hosted API and is exactly the case this must keep working in.
 */
export function isTestDataResetEnabled(env = process.env) {
  const explicitFlag = String(env.ENABLE_TEST_DATA_RESET ?? '').trim().toLowerCase();
  const appEnvironment = String(env.APP_ENV ?? '').trim().toLowerCase();

  if (['false', '0', 'off', 'no'].includes(explicitFlag)) return false;
  if (appEnvironment === 'production') return false;
  return true;
}

export function resetTestDataPreservingUsers(database = db) {
  const tableNames = database.prepare(`
    SELECT name
    FROM sqlite_master
    WHERE type = 'table'
      AND name NOT LIKE 'sqlite_%'
    ORDER BY name ASC
  `).all().map((row) => row.name);

  if (!tableNames.includes('users')) throw new Error('The users table is missing; refusing to reset an unexpected database.');

  const tablesToClear = tableNames
    .filter((tableName) => !PRESERVED_TABLES.has(tableName) && tableName !== 'audit_logs')
    .concat(tableNames.includes('audit_logs') ? ['audit_logs'] : []);
  const immutableDeleteTrigger = database.prepare(`
    SELECT name FROM sqlite_master
    WHERE type = 'trigger' AND name = 'prevent_audit_log_delete'
  `).get();

  // Audit rows are intentionally immutable in normal operation. A full test reset
  // is the one explicit maintenance path allowed to remove them.
  database.exec('DROP TRIGGER IF EXISTS prevent_audit_log_delete');
  try {
    database.pragma('foreign_keys = OFF');
    const clear = database.transaction(() => {
      let rowsRemoved = 0;
      const clearedTables = [];

      for (const tableName of tablesToClear) {
        const quotedTable = quoteIdentifier(tableName);
        const rowCount = Number(database.prepare(`SELECT COUNT(*) AS count FROM ${quotedTable}`).get().count || 0);
        database.exec(`DELETE FROM ${quotedTable}`);
        rowsRemoved += rowCount;
        clearedTables.push(tableName);
      }

      const sequenceTableExists = database.prepare(`
        SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'
      `).get();
      if (sequenceTableExists) database.exec('DELETE FROM sqlite_sequence');

      return { rowsRemoved, clearedTables, usersPreserved: true };
    });

    return clear();
  } finally {
    try {
      database.pragma('foreign_keys = ON');
    } finally {
      if (immutableDeleteTrigger) {
        database.exec(`
          CREATE TRIGGER IF NOT EXISTS prevent_audit_log_delete
          BEFORE DELETE ON audit_logs
          BEGIN
            SELECT RAISE(ABORT, 'Audit records are immutable.');
          END;
        `);
      }
    }
  }
}
