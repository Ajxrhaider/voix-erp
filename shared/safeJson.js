/**
 * safe Json
 *
 * Code imported by both the browser bundle and the API, so behaviour cannot drift.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
export function tryParseJson(value) {
  if (typeof value !== 'string') return { ok: false, value: null };
  try {
    return { ok: true, value: JSON.parse(value) };
  } catch {
    return { ok: false, value: null };
  }
}

export function parseJson(value, fallback = null) {
  const result = tryParseJson(value);
  return result.ok ? result.value : fallback;
}

export function parseJsonArray(value, fallback = []) {
  if (Array.isArray(value)) return value;
  const result = tryParseJson(value);
  return result.ok && Array.isArray(result.value) ? result.value : fallback;
}

export function parseJsonObject(value, fallback = {}) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  const result = tryParseJson(value);
  return result.ok && result.value && typeof result.value === 'object' && !Array.isArray(result.value)
    ? result.value
    : fallback;
}

export function parseJsonObjectArray(value, fallback = []) {
  const entries = parseJsonArray(value, fallback);
  return Array.isArray(entries)
    ? entries.filter((entry) => entry && typeof entry === 'object' && !Array.isArray(entry))
    : fallback;
}

export function parseJsonStringArray(value, fallback = []) {
  const entries = parseJsonArray(value, fallback);
  return Array.isArray(entries)
    ? entries.filter((entry) => typeof entry === 'string')
    : fallback;
}
