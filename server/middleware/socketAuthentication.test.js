/**
 * socket Authentication (test)
 *
 * Express middleware.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { Server } from 'socket.io';
import { io as createSocketClient } from 'socket.io-client';
import {
  authenticatedSessionRoom,
  createSocketAuthenticationMiddleware,
  emitSessionRevoked,
  startSocketSessionMonitor
} from './socketAuthentication.js';

test('live update sockets require an active session and only its session room receives revocation events', async () => {
  const httpServer = http.createServer();
  const ioServer = new Server(httpServer, { cors: { origin: '*' } });
  let sessionActive = true;
  const validateSessionToken = (token) => {
    if (token === 'valid-session-token') {
      return sessionActive
        ? { valid: true, claims: { id: 'EMP-SOCKET-TEST', sid: 'SOCKET-SESSION-001' } }
        : { valid: false, reason: 'revoked', claims: { id: 'EMP-SOCKET-TEST', sid: 'SOCKET-SESSION-001' } };
    }
    if (token === 'temporary-session-error') return { valid: false, reason: 'unavailable' };
    return { valid: false, reason: 'invalid' };
  };
  ioServer.use(createSocketAuthenticationMiddleware(validateSessionToken));
  ioServer.on('connection', (socket) => {
    socket.join(authenticatedSessionRoom(socket.data.sessionId));
    startSocketSessionMonitor(socket, validateSessionToken, 20);
  });

  await new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(0, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${httpServer.address().port}`;
  const clients = new Set();

  const expectRejected = async (auth) => {
    const client = createSocketClient(origin, {
      auth,
      transports: ['websocket'],
      reconnection: false,
      timeout: 2_000
    });
    clients.add(client);
    const error = await new Promise((resolve, reject) => {
      client.once('connect_error', resolve);
      client.once('connect', () => reject(new Error('An unauthenticated socket connected.')));
    });
    client.disconnect();
    return error;
  };

  try {
    const missingTokenError = await expectRejected({});
    assert.equal(missingTokenError.data.code, 'AUTH_REQUIRED');

    const invalidTokenError = await expectRejected({ token: 'expired-or-revoked' });
    assert.equal(invalidTokenError.data.code, 'AUTH_REQUIRED');

    const temporaryError = await expectRejected({ token: 'temporary-session-error' });
    assert.equal(temporaryError.data.code, 'AUTH_TEMPORARY');

    const client = createSocketClient(origin, {
      auth: { token: 'valid-session-token' },
      transports: ['websocket'],
      reconnection: false,
      timeout: 2_000
    });
    clients.add(client);
    await new Promise((resolve, reject) => {
      client.once('connect', resolve);
      client.once('connect_error', reject);
    });

    const changeEvent = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timed out waiting for a live update.')), 2_000);
      client.once('erp-data-changed', (payload) => {
        clearTimeout(timeout);
        resolve(payload);
      });
    });
    ioServer.to(authenticatedSessionRoom('SOCKET-SESSION-001')).emit('erp-data-changed', { revision: 7 });
    assert.deepEqual(await changeEvent, { revision: 7 });

    const revokedEvent = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timed out waiting for session revocation.')), 2_000);
      client.once('session-revoked', () => {
        clearTimeout(timeout);
        resolve(true);
      });
    });
    assert.equal(emitSessionRevoked(ioServer, [
      'SOCKET-SESSION-001', 'SOCKET-SESSION-001', 'invalid/session-id'
    ]), 1);
    assert.equal(await revokedEvent, true);
    assert.equal(client.connected, true, 'the client receives the revocation signal and controls its own logout flow');

    const monitorRevocationEvent = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timed out waiting for server-side session revalidation.')), 2_000);
      client.once('session-revoked', () => {
        clearTimeout(timeout);
        resolve(true);
      });
    });
    const serverDisconnect = new Promise((resolve) => client.once('disconnect', resolve));
    sessionActive = false;
    assert.equal(await monitorRevocationEvent, true);
    await serverDisconnect;
    assert.equal(client.connected, false, 'expired sockets are disconnected during periodic session revalidation');
  } finally {
    for (const client of clients) client.disconnect();
    await new Promise((resolve) => ioServer.close(resolve));
  }
});
