/**
 * private No Store
 *
 * Express middleware.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
export function privateNoStore(_req, res, next) {
  res.setHeader('Cache-Control', 'private, no-store');
  next();
}
