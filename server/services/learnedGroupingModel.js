/**
 * learned Grouping Model
 *
 * Server-side service used by more than one route module.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import { estatePath } from './builtinGroupingModel.js';

// A local supervised nearest-neighbor classifier, not a language model. Each
// request trains its searchable examples from current assigned customers. No
// model files, customer examples or network calls are persisted or sent out.
const MIN_SHARED_WORDS = 2;
const MIN_NEIGHBORS = 3;
const MIN_SIMILARITY = 0.65;
const CONFLICT_SIMILARITY = 0.45;
const GENERIC_WORDS = new Set(['customer', 'client', 'internet', 'network', 'networks', 'voix', 'limited', 'ltd', 'estate']);

function tokens(name) {
  if (typeof name !== 'string') return [];
  // Bound per-record memory and avoid letting repeated words inflate similarity.
  return [...new Set((name.slice(0, 300).normalize('NFKD').toLowerCase().match(/[a-z]{4,}/g) || [])
    .filter((word) => !GENERIC_WORDS.has(word)))].slice(0, 30);
}

export function suggestFromLearnedNames(customers, examples, groups) {
  const groupMap = new Map(groups.map((group) => [group.id, group]));
  const index = new Map();
  for (const example of examples) {
    const path = estatePath(example.group_id, groupMap);
    const words = tokens(example.name);
    if (!path || words.length < MIN_SHARED_WORDS) continue;
    const record = { path, words };
    for (const word of words) {
      if (!index.has(word)) index.set(word, []);
      index.get(word).push(record);
    }
  }

  return customers.flatMap((customer) => {
    const words = tokens(customer.name);
    if (words.length < MIN_SHARED_WORDS) return [];
    // The inverted index avoids scanning unrelated training examples. Each
    // training record contributes once per distinct shared token.
    const shared = new Map();
    for (const word of words) {
      for (const record of index.get(word) || []) shared.set(record, (shared.get(record) || 0) + 1);
    }
    const estates = new Map();
    for (const [record, overlap] of shared) {
      if (overlap < MIN_SHARED_WORDS) continue;
      const similarity = overlap / Math.sqrt(words.length * record.words.length);
      if (similarity < CONFLICT_SIMILARITY) continue;
      const entry = estates.get(record.path.estateId) || { path: record.path, neighbors: 0 };
      if (similarity >= MIN_SIMILARITY) entry.neighbors += 1;
      estates.set(record.path.estateId, entry);
    }
    // Even weak competing estate evidence causes abstention. The model never
    // infers houses and does not mutate customer or group records.
    if (estates.size !== 1) return [];
    const { path, neighbors } = estates.values().next().value;
    if (neighbors < MIN_NEIGHBORS) return [];
    const { estateId, ...suggestion } = path;
    return [{ customer_id: customer.id, name: customer.name, voix_no: customer.voix_no, ...suggestion,
      reason: `Name similarity to ${neighbors} assigned accounts in this estate; house not inferred. Verify before applying.` }];
  });
}
