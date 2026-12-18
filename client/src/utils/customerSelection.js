/**
 * Customer selection
 *
 * Native datalist entries carry the stable internal id alongside the name and
 * Voix number so identically named customers remain distinguishable. Lookup
 * stays strict: a value that maps to more than one profile is never guessed —
 * the caller must show the operator the collision instead of linking a record
 * to the wrong customer.
 */
export function customerSelectionLabel(customer) {
  return `${customer.name || 'Unnamed customer'} — ${customer.voix_no || 'No Voix number'} [${customer.id}]`;
}

export function resolveCustomerSelection(customers, input) {
  const value = String(input || '').trim();
  if (!value) return null;
  // Treat name, number and label consistently: if any value maps to multiple
  // profiles, including collisions across fields, do not guess an owner.
  const matches = customers.filter((customer) => [customerSelectionLabel(customer), customer.name, customer.voix_no]
    .some((candidate) => typeof candidate === 'string' && candidate.trim() === value));
  return matches.length === 1 ? matches[0] : null;
}
