/**
 * audit Log
 *
 * Server-side service used by more than one route module.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import db from '../db.js';
import { parseJson } from '../../shared/safeJson.js';

export function writeAuditLog({ actorUserId = null, actorLabel = 'System', entityType, entityId, action, oldValue = null, newValue = null }) {
  if (!entityType || entityId === null || entityId === undefined || !action) {
    throw new Error('Audit event requires an entity type, entity ID, and action.');
  }
  const result = db.prepare(`
    INSERT INTO audit_logs (
      actor_user_id, actor_label, entity_type, entity_id, action, old_value_json, new_value_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    actorUserId || null,
    String(actorLabel || 'System').slice(0, 200),
    String(entityType).slice(0, 80),
    String(entityId).slice(0, 160),
    String(action).slice(0, 80),
    oldValue === null ? null : JSON.stringify(oldValue),
    newValue === null ? null : JSON.stringify(newValue)
  );
  return result.lastInsertRowid;
}

export function listAuditLogs({ entityType = null, entityId = null, limit = 100 } = {}) {
  const count = Math.min(Math.max(Number.parseInt(limit, 10) || 100, 1), 500);
  const filters = [];
  const values = [];
  if (entityType) { filters.push('entity_type = ?'); values.push(String(entityType).slice(0, 80)); }
  if (entityId) { filters.push('entity_id = ?'); values.push(String(entityId).slice(0, 160)); }
  const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
  return db.prepare(`
    SELECT id, actor_user_id, actor_label, entity_type, entity_id, action,
      old_value_json, new_value_json, created_at
    FROM audit_logs ${where}
    ORDER BY id DESC LIMIT ?
  `).all(...values, count).map((entry) => ({
    ...entry,
    old_value: parseJson(entry.old_value_json, null),
    new_value: parseJson(entry.new_value_json, null)
  }));
}

export function listAuditEventPage({ query = '', from = null, to = null, beforeId = null, limit = 50 } = {}) {
  const pageSize = Math.min(Math.max(Number.isSafeInteger(Number(limit)) ? Number(limit) : 50, 1), 100);
  const filters = [];
  const values = [];
  const search = String(query || '').trim().slice(0, 120);
  if (search) {
    filters.push(`(
      instr(lower(coalesce(actor_label, '')), lower(?)) > 0
      OR instr(lower(coalesce(entity_type, '')), lower(?)) > 0
      OR instr(lower(coalesce(entity_id, '')), lower(?)) > 0
      OR instr(lower(coalesce(action, '')), lower(?)) > 0
    )`);
    values.push(search, search, search, search);
  }
  if (from) {
    filters.push('created_at >= ?');
    values.push(`${from} 00:00:00`);
  }
  if (to) {
    filters.push("created_at < datetime(?, '+1 day')");
    values.push(to);
  }
  if (Number.isSafeInteger(Number(beforeId)) && Number(beforeId) > 0) {
    filters.push('id < ?');
    values.push(Number(beforeId));
  }

  const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
  const rows = db.prepare(`
    SELECT id, actor_label, entity_type, entity_id, action, created_at
    FROM audit_logs
    ${where}
    ORDER BY id DESC
    LIMIT ?
  `).all(...values, pageSize + 1);
  const hasMore = rows.length > pageSize;
  const entries = rows.slice(0, pageSize);
  return {
    entries,
    has_more: hasMore,
    next_cursor: hasMore && entries.length ? entries[entries.length - 1].id : null
  };
}
