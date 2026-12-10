/**
 * socket Authentication
 *
 * Express middleware.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
const SESSION_ROOM_PREFIX = 'authenticated-session:';
const SAFE_SESSION_ID = /^[A-Za-z0-9._:-]{1,128}$/;
export const SOCKET_SESSION_REVALIDATION_INTERVAL_MS = 60_000;

export function authenticatedSessionRoom(sessionId) {
  if (typeof sessionId !== 'string' || !SAFE_SESSION_ID.test(sessionId)) return null;
  return `${SESSION_ROOM_PREFIX}${sessionId}`;
}

export function createSocketAuthenticationMiddleware(validateSessionToken) {
  if (typeof validateSessionToken !== 'function') {
    throw new TypeError('A session-token validator is required.');
  }

  return (socket, next) => {
    const token = socket.handshake?.auth?.token;
    const validation = validateSessionToken(token);
    if (validation?.valid && validation.claims?.id && validation.claims?.sid) {
      socket.data.userId = String(validation.claims.id);
      socket.data.sessionId = String(validation.claims.sid);
      return next();
    }

    const error = new Error('Authentication required.');
    error.data = {
      code: validation?.reason === 'unavailable' ? 'AUTH_TEMPORARY' : 'AUTH_REQUIRED'
    };
    return next(error);
  };
}

export function startSocketSessionMonitor(
  socket,
  validateSessionToken,
  intervalMs = SOCKET_SESSION_REVALIDATION_INTERVAL_MS
) {
  const revalidateSession = () => {
    let validation;
    try {
      validation = validateSessionToken(socket.handshake?.auth?.token);
    } catch {
      return;
    }
    if (validation?.valid || validation?.reason === 'unavailable') return;

    socket.emit('session-revoked');
    socket.disconnect(true);
    clearInterval(timer);
  };

  const timer = setInterval(revalidateSession, intervalMs);
  timer.unref?.();
  socket.once('disconnect', () => clearInterval(timer));
  return () => clearInterval(timer);
}

export function emitSessionRevoked(io, sessionIds) {
  if (!io || typeof io.to !== 'function' || !Array.isArray(sessionIds)) return 0;

  let notified = 0;
  const uniqueSessionIds = new Set(sessionIds);
  for (const sessionId of uniqueSessionIds) {
    const room = authenticatedSessionRoom(sessionId);
    if (!room) continue;
    io.to(room).emit('session-revoked');
    notified += 1;
  }
  return notified;
}
