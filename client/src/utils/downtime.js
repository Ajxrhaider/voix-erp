/**
 * Downtime
 *
 * Datetime helpers for full-outage records. datetime-local inputs use browser
 * time (the operator's wall clock) while the API stores ISO UTC, so every
 * conversion here is explicit in both directions and rejects unparseable
 * values instead of emitting NaN dates.
 */
export function toLocalDateTimeValue(value) {
  if (!value) return '';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return '';
  return new Date(parsed.getTime() - parsed.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export function localDateTimeToIso(value) {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

export function getElapsedDowntimeSeconds(startValue, endValue) {
  const start = new Date(startValue || '').getTime();
  const end = new Date(endValue || '').getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return Math.floor((end - start) / 1000);
}

export function formatDowntimeDuration(seconds) {
  if (seconds === null || seconds === undefined || seconds === '') return '—';
  const totalSeconds = Number(seconds);
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return '—';
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const parts = [];
  if (days) parts.push(`${days}d`);
  if (hours || days) parts.push(`${hours}h`);
  if (minutes || parts.length === 0) parts.push(`${minutes}m`);
  return parts.join(' ');
}

export function formatDowntimeDate(value) {
  if (!value) return '—';
  const rawDate = String(value).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) return String(value);
  const [year, month, day] = rawDate.split('-').map(Number);
  const validated = new Date(Date.UTC(year, month - 1, day));
  if (Number.isNaN(validated.getTime()) || validated.toISOString().slice(0, 10) !== rawDate) return String(value);
  const localDate = new Date(`${rawDate}T00:00:00`);
  return localDate.toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function formatDowntimeDateTime(value) {
  if (!value) return '—';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? String(value)
    : parsed.toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' });
}
