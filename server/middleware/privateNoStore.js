export function privateNoStore(_req, res, next) {
  res.setHeader('Cache-Control', 'private, no-store');
  next();
}
