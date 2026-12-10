/**
 * payment Webhooks
 *
 * Express route module mounted under /api; role-gated and audited.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import { logServerError } from '../utils/safeLogger.js';
import express from 'express';
import { timingSafeEqual } from 'node:crypto';
import { paymentWebhookSignature, reconcileSettledPayment } from '../services/paymentReconciliation.js';

const router = express.Router();

function signaturesMatch(rawBody, suppliedHeader, secret) {
  const supplied = String(suppliedHeader || '').trim().replace(/^sha256=/i, '').toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(supplied)) return false;
  const expected = paymentWebhookSignature(rawBody, secret);
  if (!expected) return false;
  const suppliedBuffer = Buffer.from(supplied, 'hex');
  const expectedBuffer = Buffer.from(expected, 'hex');
  return suppliedBuffer.length === expectedBuffer.length && timingSafeEqual(suppliedBuffer, expectedBuffer);
}

router.post('/:provider', async (req, res) => {
  const secret = String(process.env.PAYMENT_WEBHOOK_SECRET || '');
  if (secret.length < 32) {
    return res.status(503).json({ message: 'Signed payment webhook reconciliation is not configured.' });
  }
  if (!Buffer.isBuffer(req.rawBody)) return res.status(400).json({ message: 'Raw request body is required for signature verification.' });
  if (!signaturesMatch(req.rawBody, req.get('x-voix-signature'), secret)) {
    return res.status(401).json({ message: 'Payment webhook signature is invalid.' });
  }
  if (String(req.body?.type || '').toLowerCase() !== 'payment.succeeded') {
    return res.status(202).json({ received: true, ignored: true, message: 'Only payment.succeeded events are reconciled.' });
  }

  try {
    const result = await reconcileSettledPayment({
      provider: req.params.provider,
      payload: req.body,
      io: req.io
    });
    if (result.invalidCustomer) return res.status(404).json({ message: 'The signed payment references an unknown customer profile.' });
    if (result.receipt_dispatch_pending) {
      return res.status(503).json({
        received: true,
        reconciled: true,
        ...result,
        message: 'Payment was reconciled, but receipt email is pending. The provider may safely retry this event.'
      });
    }
    return res.status(200).json({ received: true, ...result });
  } catch (error) {
    if (error.statusCode === 400) return res.status(400).json({ message: error.message });
    logServerError('signed_payment_webhook_reconciliation_failed', error, req);
    return res.status(500).json({ message: 'Payment could not be reconciled. The provider may safely retry this event.' });
  }
});

export default router;
