/**
 * customer Matching
 *
 * Server-side service used by more than one route module.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import db from '../db.js';

function findIdsByName(name) {
  const value = String(name || '').trim();
  if (!value) return [];
  return db.prepare(`
    SELECT id FROM customers
    WHERE lower(trim(name)) = lower(trim(?))
    LIMIT 2
  `).all(value).map(({ id }) => id);
}

export function findUniqueCustomerByName(name) {
  const matches = findIdsByName(name);
  return matches.length === 1 ? { id: matches[0] } : null;
}

function findIdsByIpAddress(ipAddress) {
  const value = String(ipAddress || '').trim();
  if (!value) return [];
  return db.prepare(`
    SELECT id FROM customers
    WHERE trim(coalesce(ip_address, '')) = trim(?)
    LIMIT 2
  `).all(value).map(({ id }) => id);
}

// Legacy tickets may have a customer name, an IP address, or both instead of a
// stable customer ID. Link only when the available identifiers resolve to one
// unambiguous profile; conflicting or shared identifiers are deliberately left
// unlinked for a staff member to resolve rather than attaching data arbitrarily.
export function findUniqueCustomerByLegacyIdentifiers(name, ipAddress) {
  const customerName = String(name || '').trim();
  const customerIpAddress = String(ipAddress || '').trim();
  const nameIds = findIdsByName(customerName);
  const ipIds = findIdsByIpAddress(customerIpAddress);

  // Limits on each individual lookup detect ambiguity, but intersecting two
  // truncated lists can invent a unique match (or miss the real one). When
  // both identifiers exist, query their complete intersection with LIMIT 2.
  if (nameIds.length && ipIds.length) {
    const matches = db.prepare(`
      SELECT id FROM customers
      WHERE lower(trim(name)) = lower(trim(?))
        AND trim(coalesce(ip_address, '')) = trim(?)
      LIMIT 2
    `).all(customerName, customerIpAddress);
    return matches.length === 1 ? { id: matches[0].id } : null;
  }
  const matches = nameIds.length ? nameIds : ipIds;
  return matches.length === 1 ? { id: matches[0] } : null;
}
