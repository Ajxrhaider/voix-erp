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

export function isTestDataResetEnabled(env = process.env) {
  const appEnvironment = String(env.APP_ENV || env.NODE_ENV || '').trim().toLowerCase();
  const nodeEnvironment = String(env.NODE_ENV || '').trim().toLowerCase();
  const allowedEnvironments = new Set(['development', 'test', 'testing', 'staging']);
  const explicitlyNonProductionTestEnvironment = new Set(['test', 'testing', 'staging']).has(appEnvironment);
  return env.ENABLE_TEST_DATA_RESET === 'true'
    && allowedEnvironments.has(appEnvironment)
    && (nodeEnvironment !== 'production' || explicitlyNonProductionTestEnvironment);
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
