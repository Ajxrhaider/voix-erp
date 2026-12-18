/**
 * Built-in grouping model
 *
 * A small, deterministic, example-based model — not a language model. It is
 * built from the current assignments in memory on each request; no weights or
 * data are downloaded or persisted. It abstains on disagreement (returning
 * null) rather than guessing a group the assignment does not support.
 */
function customerPrefix(value) {
  const match = String(value || '').trim().match(/^(VN-[^-]+-[^-]+-(?:OLT|RB|SW)\d+)-[^-]+/i);
  return match ? match[1].toUpperCase() : '';
}

export function estatePath(groupId, groupsById) {
  const seen = new Set();
  const path = [];
  let current = groupsById.get(groupId);
  while (current) {
    if (seen.has(current.id)) return null;
    seen.add(current.id);
    path.push(current);
    current = current.parent_id ? groupsById.get(current.parent_id) : null;
    if (!current && path.at(-1).parent_id) return null;
  }
  path.reverse();
  const estateIndex = path.findIndex((group) => group.group_type === 'estate');
  if (estateIndex < 0) return null;
  const prefix = path.slice(0, estateIndex + 1);
  const types = prefix.map((group) => group.group_type).join('/');
  if (types !== 'network/line/estate' && types !== 'network/estate') return null;
  const names = Object.fromEntries(prefix.map((group) => [group.group_type, group.name]));
  if (Object.values(names).some((name) => typeof name !== 'string' || !name.trim() || name.length > 100 || /[\x00-\x1f\x7f]/.test(name))) return null;
  return { estateId: prefix.at(-1).id, network: names.network, line: names.line || '', estate: names.estate, house: '' };
}

export function suggestFromAssignments(customers, examples, groups) {
  const groupMap = new Map(groups.map((group) => [group.id, group]));
  const evidence = new Map();
  for (const example of examples) {
    const key = customerPrefix(example.voix_no);
    const path = estatePath(example.group_id, groupMap);
    if (!key || !path) continue;
    if (!evidence.has(key)) evidence.set(key, new Map());
    const byEstate = evidence.get(key);
    const previous = byEstate.get(path.estateId);
    byEstate.set(path.estateId, { path, count: (previous?.count || 0) + 1 });
  }
  return customers.flatMap((customer) => {
    const candidates = evidence.get(customerPrefix(customer.voix_no));
    if (!candidates || candidates.size !== 1) return [];
    const candidate = candidates.values().next().value;
    if (candidate.count < 2) return [];
    const { estateId, ...path } = candidate.path;
    return [{ customer_id: customer.id, name: customer.name, voix_no: customer.voix_no, ...path,
      reason: `Same Voix prefix as ${candidate.count} assigned accounts in this estate; house not inferred.` }];
  });
}
