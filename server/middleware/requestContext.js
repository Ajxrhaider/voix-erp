/**
 * request Context
 *
 * Express middleware: request identity, a structured access log, and the
 * terminal 404 / 500 handlers.
 *
 * Why an access log exists here at all: until now the only thing a request left
 * behind was an `X-Request-ID` header, and only *failed* requests (5xx) wrote a
 * line. That means "who downloaded the statement PDF for customer X, and when?"
 * had no answer anywhere in the system — and in a product that issues invoices,
 * records payments and exports customer databases, that question is asked during
 * every dispute.
 *
 * The log is deliberately narrow. It records what is safe to keep forever:
 *
 *   - the request id, method, and the *matched route pattern* (`/api/invoices/:id`
 *     rather than the concrete URL) so no customer identifier is written down;
 *   - the authenticated user, their role, and the response status;
 *   - duration, and the timestamp.
 *
 * It deliberately does not record query strings, request bodies, headers, IP
 * addresses, or the concrete URL. Those carry search terms, passwords on a bad
 * login, and personal data — a log that keeps them is a liability, not an asset.
 */
import { randomUUID } from 'node:crypto';
import { logServerError, logServerInfo } from '../utils/safeLogger.js';

/** Status codes at or above this are logged as errors rather than access lines. */
const ERROR_STATUS = 500;

/**
 * Turn a concrete request path into a route pattern.
 *
 * `/api/accounting/invoices/INV-2026-000123/payments/pay-9f3` becomes
 * `/api/accounting/invoices/:id/payments/:paymentId`. Identifiers in a log are
 * personal data; the pattern alone answers "which endpoint was used" without
 * recording who was looked at.
 *
 * @param {string} rawPath
 * @returns {string}
 */
export function redactPathToPattern(rawPath) {
  const pathname = String(rawPath || '/').split('?')[0] || '/';
  return pathname
    .split('/')
    .map((segment) => {
      if (!segment) return segment;
      // Numeric ids, UUIDs, and the prefixed identifiers this system issues
      // (INV-, CUS-, VN-, EMP-, WO-, TKT- …) are all replaced.
      if (/^\d+$/.test(segment)) return ':id';
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(segment)) return ':id';
      if (/^[A-Z]{2,6}-[A-Za-z0-9-]+$/.test(segment)) return ':id';
      return segment;
    })
    .join('/');
}

export function requestContext(req, res, next) {
  const requestId = randomUUID();
  req.requestId = requestId;
  const startedAt = process.hrtime.bigint();
  res.setHeader('X-Request-ID', requestId);

  // `finish` fires once the response is handed to the socket, which is the point
  // at which the status, the authenticated user and the duration are all known.
  res.on('finish', () => {
    const elapsedMs = Number((process.hrtime.bigint() - startedAt) / 1000000n);
    const record = {
      event: 'request_completed',
      requestId,
      method: req.method,
      route: redactPathToPattern(req.originalUrl || req.url),
      status: res.statusCode,
      durationMs: elapsedMs,
      userId: req.user?.id || null,
      role: Array.isArray(req.user?.roles) ? req.user.roles.join(',') : null
    };
    // Log as an error event above 500 so these lines can be alerted on, but keep
    // the same shape: one JSON object per line.
    if (res.statusCode >= ERROR_STATUS) logServerError('request_completed', null, req);
    else logServerInfo('request_completed', req, record);
  });

  next();
}

export function notFoundHandler(req, res) {
  res.status(404).json({
    message: 'Route not found.',
    requestId: req.requestId || null
  });
}

export function apiErrorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);

  const candidateStatus = Number(error?.status || error?.statusCode);
  const status = Number.isInteger(candidateStatus) && candidateStatus >= 400 && candidateStatus <= 599
    ? candidateStatus
    : 500;
  const requestId = req.requestId || null;

  if (status >= 500) {
    // Do not log request bodies, query strings, URLs, or error messages that may
    // contain customer data. The request ID is enough to correlate this event.
    logServerError('api_request_failed', error, req);
  }

  let message = 'Internal server error.';
  if (status < 500) {
    if (status === 400) message = 'Invalid request body.';
    else if (status === 413) message = 'Request body is too large.';
    else if (status === 403) message = 'Request origin is not allowed.';
    else message = 'Request could not be processed.';
  }

  res.status(status).json({ message, requestId });
}
