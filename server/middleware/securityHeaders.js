/**
 * security Headers
 *
 * Express middleware.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
export function createSecurityHeaders({ production = process.env.NODE_ENV === 'production' } = {}) {
  return function applySecurityHeaders(req, res, next) {
    res.removeHeader('X-Powered-By');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

    // Only advertise HTTPS to browsers when the request reached this API over
    // TLS (directly or through a proxy explicitly trusted by Express).
    if (production && req.secure) {
      res.setHeader('Strict-Transport-Security', 'max-age=15552000');
    }

    next();
  };
}

export const securityHeaders = createSecurityHeaders();
