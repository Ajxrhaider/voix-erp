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

  const resolvedIdentifiers = [nameIds, ipIds].filter((matches) => matches.length > 0);
  if (resolvedIdentifiers.length === 0) return null;

  const matches = resolvedIdentifiers.length === 1
    ? resolvedIdentifiers[0]
    : resolvedIdentifiers.slice(1).reduce(
      (candidateIds, currentIds) => candidateIds.filter((id) => currentIds.includes(id)),
      resolvedIdentifiers[0]
    );
  return matches.length === 1 ? { id: matches[0] } : null;
}
