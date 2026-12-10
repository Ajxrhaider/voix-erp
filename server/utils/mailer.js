/**
 * mailer
 *
 * Server helper used by routes and services.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import { logServerError, logServerInfo } from './safeLogger.js';

export const sendEmail = async (to, subject, text, attachments = []) => {
  if (!to) return false;

  if (!process.env.SMTP_HOST || !process.env.SMTP_USER) {
    logServerInfo('email_delivery_skipped_smtp_unconfigured');
    return false;
  }

  try {
    const nodemailer = await import('nodemailer');
    const transporter = nodemailer.default.createTransport({
      host: process.env.SMTP_HOST,
      port: process.env.SMTP_PORT || 587,
      secure: process.env.SMTP_PORT == 465,
      auth: {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS
      }
    });

    await transporter.sendMail({
      from: `"Voix ERP" <${process.env.SMTP_FROM || process.env.SMTP_USER}>`,
      to,
      subject,
      text,
      ...(attachments.length ? { attachments } : {})
    });
    logServerInfo('email_sent');
    return true;
  } catch (error) {
    logServerError('email_delivery_failed', error);
    return false;
  }
};
