/**
 * customer Voix Number
 *
 * Server-side service used by more than one route module.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import { randomInt } from 'node:crypto';

const MIN_VOIX_NUMBER = 100_000;
const MAX_VOIX_NUMBER = 1_000_000;
const MAX_GENERATION_ATTEMPTS = 32;

export function generateUniqueCustomerVoixNumber(database, nextNumber = () => randomInt(MIN_VOIX_NUMBER, MAX_VOIX_NUMBER)) {
  if (!database || typeof database.prepare !== 'function') {
    throw new TypeError('A customer database connection is required.');
  }

  const existingNumber = database.prepare('SELECT 1 FROM customers WHERE voix_no = ? LIMIT 1');
  for (let attempt = 0; attempt < MAX_GENERATION_ATTEMPTS; attempt += 1) {
    const number = nextNumber();
    if (!Number.isSafeInteger(number) || number < MIN_VOIX_NUMBER || number >= MAX_VOIX_NUMBER) {
      throw new RangeError('Voix number generator returned an invalid value.');
    }

    const candidate = `VX-${number}`;
    if (!existingNumber.get(candidate)) return candidate;
  }

  const error = new Error('A unique customer Voix number could not be allocated.');
  error.code = 'CUSTOMER_VOIX_NUMBER_EXHAUSTED';
  throw error;
}
