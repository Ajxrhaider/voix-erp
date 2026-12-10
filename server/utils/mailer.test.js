/**
 * mailer (test)
 *
 * Server helper used by routes and services.
 *
 * Test-only file: it renders the component in jsdom (or drives the API in
 * node) with synthetic data, so it must never depend on a real database.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sendEmail } from './mailer.js';

test('offline email logging omits recipient, subject, and message contents', async () => {
  const previousHost = process.env.SMTP_HOST;
  const previousUser = process.env.SMTP_USER;
  const previousInfo = console.info;
  const loggedMessages = [];
  delete process.env.SMTP_HOST;
  delete process.env.SMTP_USER;
  console.info = (message) => loggedMessages.push(message);

  let sent;
  try {
    sent = await sendEmail(
      'customer.private@example.test',
      'Sensitive payment reminder',
      'Private account balance and customer details.'
    );
  } finally {
    console.info = previousInfo;
    if (previousHost === undefined) delete process.env.SMTP_HOST;
    else process.env.SMTP_HOST = previousHost;
    if (previousUser === undefined) delete process.env.SMTP_USER;
    else process.env.SMTP_USER = previousUser;
  }

  assert.equal(sent, false);
  assert.equal(loggedMessages.length, 1);
  assert.deepEqual(JSON.parse(loggedMessages[0]), { event: 'email_delivery_skipped_smtp_unconfigured' });
  for (const sensitiveValue of [
    'customer.private@example.test',
    'Sensitive payment reminder',
    'Private account balance and customer details.'
  ]) {
    assert.equal(loggedMessages[0].includes(sensitiveValue), false);
  }
});
