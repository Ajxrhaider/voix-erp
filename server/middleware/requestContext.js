import { randomUUID } from 'node:crypto';

export function requestContext(req, res, next) {
  const requestId = randomUUID();
  req.requestId = requestId;
  res.setHeader('X-Request-ID', requestId);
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
    console.error(JSON.stringify({
      event: 'api_request_failed',
      requestId,
      method: req.method,
      errorName: error?.name || 'Error'
    }));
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
