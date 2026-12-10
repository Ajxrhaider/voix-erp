/**
 * OTDR distance parsing shared by the API and the browser.
 *
 * Field teams record the distance to a fiber cut as `1452`, `1,452m`,
 * `1 452 metres`, `1.45km` or `1452.5 m`. The database stores a single
 * canonical number of metres, so both sides of the wire must normalise the
 * same way — otherwise a report the browser accepted would be rejected by the
 * API (or stored as 1 metre instead of 1 kilometre).
 */

/** Upper bound keeps a typo from overflowing the charting and export maths. */
export const MAX_OTDR_METRES = 1_000_000;

/**
 * Convert operator input into metres.
 *
 * @param {string|number|null|undefined} value Raw field value.
 * @returns {number|null} Metres (one decimal place) or `null` when unusable.
 */
export function parseOtdrDistance(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 && value <= MAX_OTDR_METRES ? value : null;
  }
  const raw = String(value ?? '').trim();
  if (!raw) return null;

  // Detect the unit first so a decimal point inside "1.45km" survives cleaning.
  const unitMatch = raw.match(/(km|kilomet(?:er|re)s?|m|met(?:er|re)s?)\s*$/i);
  const unit = unitMatch ? unitMatch[1].toLowerCase() : null;
  const numericPart = unitMatch ? raw.slice(0, unitMatch.index) : raw;

  const cleaned = numericPart.replace(/[,\s_]/g, '');
  if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return null;

  const isKilometres = unit === 'km' || Boolean(unit?.startsWith('kilomet'));
  const metres = Number(cleaned) * (isKilometres ? 1000 : 1);
  if (!Number.isFinite(metres) || metres <= 0 || metres > MAX_OTDR_METRES) return null;
  return Math.round(metres * 10) / 10;
}

/**
 * Render metres back into the compact form used in reports and exports.
 *
 * @param {number|null|undefined} metres
 * @returns {string} e.g. `250 m`, `1.45 km`, or an empty string when invalid.
 */
export function formatOtdrDistance(metres) {
  const value = Number(metres);
  if (!Number.isFinite(value) || value <= 0) return '';
  if (value >= 1000) {
    const km = Math.round((value / 1000) * 100) / 100;
    return `${km.toLocaleString('en-NG', { maximumFractionDigits: 2 })} km`;
  }
  return `${value.toLocaleString('en-NG', { maximumFractionDigits: 1 })} m`;
}
