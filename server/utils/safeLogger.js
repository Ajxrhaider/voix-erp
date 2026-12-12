/**
 * safe Logger
 *
 * Server helper used by routes and services.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
const SAFE_EVENT_NAME = /^[a-z][a-z0-9_]{0,95}$/;
const SAFE_REQUEST_ID = /^[0-9a-f-]{36}$/i;
const SAFE_METHOD = /^(GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)$/;
const SAFE_ERROR_NAME = /^[A-Z][A-Za-z0-9]{0,39}$/;

function createLogRecord(event, error, request) {
  const record = {
    event: typeof event === 'string' && SAFE_EVENT_NAME.test(event) ? event : 'server_error'
  };
  const requestId = request?.requestId;
  const method = request?.method;
  if (typeof requestId === 'string' && SAFE_REQUEST_ID.test(requestId)) record.requestId = requestId;
  if (typeof method === 'string' && SAFE_METHOD.test(method)) record.method = method;
  if (error) {
    record.errorName = typeof error.name === 'string' && SAFE_ERROR_NAME.test(error.name)
      ? error.name
      : 'Error';
  }
  return record;
}

export function logServerError(event, error, request) {
  console.error(JSON.stringify(createLogRecord(event, error, request)));
}

/**
 * Write an informational line.
 *
 * `details` carries the access-log fields (route pattern, status, duration,
 * authenticated user). It is merged *after* the validated base record so a
 * caller cannot overwrite `event` or `requestId`, and every value is coerced to
 * a short primitive — an object here would stringify the whole request.
 */
export function logServerInfo(event, request, details = null) {
  const record = createLogRecord(event, null, request);
  if (details && typeof details === 'object') {
    for (const [key, value] of Object.entries(details)) {
      if (key === 'event' || key === 'requestId') continue;
      if (value === null || value === undefined) continue;
      if (typeof value === 'object') continue;
      record[key] = typeof value === 'string' ? value.slice(0, 120) : value;
    }
  }
  console.info(JSON.stringify(record));
}
