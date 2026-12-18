/**
 * Business date
 *
 * Billing and operational records share a business day independent of the
 * server timezone (Africa/Lagos). All date math goes through this helper so a
 * server hosting anywhere else still records the same calendar day as the
 * office.
 */
const BUSINESS_TIME_ZONE = 'Africa/Lagos';

export function getBusinessDateIso(date = new Date()) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: BUSINESS_TIME_ZONE,
    calendar: 'gregory',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(date);
  const dateParts = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  if (!dateParts.year || !dateParts.month || !dateParts.day) return '';
  return `${dateParts.year.padStart(4, '0')}-${dateParts.month}-${dateParts.day}`;
}
