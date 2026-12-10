/**
 * billing Dates
 *
 * Framework-free client helper; unit tested where behaviour matters.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
const MAX_SUBSCRIPTION_MONTHS = 120;
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function daysInMonth(year, monthIndex) {
  if (monthIndex !== 1) return DAYS_IN_MONTH[monthIndex];
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return leapYear ? 29 : 28;
}

export function addMonthsClamped(isoDate, months) {
  const match = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match || !Number.isSafeInteger(months) || months <= 0) return '';

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month - 1)) return '';

  const monthIndex = month - 1 + Math.min(months, MAX_SUBSCRIPTION_MONTHS);
  const targetYear = year + Math.floor(monthIndex / 12);
  if (targetYear > 9999) return '';
  const targetMonth = monthIndex % 12;
  // Clamp month-end dates rather than allowing JavaScript date rollover.
  const targetDay = Math.min(day, daysInMonth(targetYear, targetMonth));

  return `${String(targetYear).padStart(4, '0')}-${String(targetMonth + 1).padStart(2, '0')}-${String(targetDay).padStart(2, '0')}`;
}

export function getLocalIsoDate(date = new Date()) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function getBusinessIsoDate(date = new Date()) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Lagos',
    calendar: 'gregory',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(date).map(({ type, value }) => [type, value]));
  if (!parts.year || !parts.month || !parts.day) return '';
  return `${parts.year.padStart(4, '0')}-${parts.month}-${parts.day}`;
}
