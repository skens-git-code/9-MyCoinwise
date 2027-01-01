/* —————————————————————————————————————
 * Financial Arithmetic Utilities (Integer Minor Units)
 * Provides minor-unit arithmetic for callers. Financial values stored as
 * MongoDB Numbers and calculations that bypass this module remain floating-point.
 *
 * Examples:
 *   0.1 + 0.2 in raw float  === 0.30000000000000004
 *   addMoney(0.1, 0.2)      === 0.3
 * ————————————————————————————————————— */

'use strict';

// Currencies with 0 or 3 minor-unit decimal places (ISO 4217).
const ZERO_DECIMAL_CURRENCIES = new Set(['JPY', 'KRW', 'VND', 'CLP', 'ISK']);
const THREE_DECIMAL_CURRENCIES = new Set(['BHD', 'KWD', 'OMR', 'JOD', 'TND']);

/**
 * Returns the number of decimal digits for a currency code.
 * @param {string} [currency='INR']
 * @returns {number}
 */
function currencyDecimals(currency = 'INR') {
  const code = String(currency || 'INR').trim().toUpperCase();
  if (ZERO_DECIMAL_CURRENCIES.has(code)) return 0;
  if (THREE_DECIMAL_CURRENCIES.has(code)) return 3;
  return 2;
}

/**
 * Returns the integer factor (10 ** decimals) for a currency code.
 * @param {string} [currency='INR']
 * @returns {number}
 */
function currencyFactor(currency = 'INR') {
  return 10 ** currencyDecimals(currency);
}

/**
 * Converts a decimal value to minor units, rounding half away from zero. Decimal
 * digits are processed as integers, including scientific-notation inputs.
 *
 * @param {number|string} value
 * @param {string} [currency='INR']
 * @returns {number}
 */
function toMinorUnits(value, currency = 'INR') {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  let source = String(value).trim();
  if (!source) return 0;
  source = source.replace(/^([+-]?)\./, (_match, sign) => `${sign}0.`);
  const match = source.match(/^([+-]?)(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i);
  if (!match) throw new TypeError('Invalid monetary amount.');
  const fraction = match[3] || '';
  const exponent = Number(match[4] || 0);
  const shift = exponent - fraction.length + currencyDecimals(currency);
  const coefficient = BigInt(match[2] + fraction);
  let minor;
  if (shift >= 0) {
    if (shift > 100) throw new RangeError('Monetary amount exceeds safe integer range.');
    minor = coefficient * (10n ** BigInt(shift));
  } else if (shift < -100) {
    minor = 0n;
  } else {
    const divisor = 10n ** BigInt(-shift);
    minor = coefficient / divisor;
    if ((coefficient % divisor) * 2n >= divisor) minor += 1n;
  }
  if (minor > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('Monetary amount exceeds safe integer range.');
  return Number(match[1] === '-' ? -minor : minor);
}

/**
 * Converts integer minor units (e.g. 1234) back to major units (e.g. 12.34).
 *
 * @param {number} minorUnits
 * @param {string} [currency='INR']
 * @returns {number}
 */
function fromMinorUnits(minorUnits, currency = 'INR') {
  const num = Number(minorUnits);
  if (!Number.isFinite(num)) return 0;
  if (!Number.isSafeInteger(num)) throw new RangeError('Minor units must be a safe integer.');
  const factor = currencyFactor(currency);
  if (factor === 1) return num;
  return Number((num / factor).toFixed(currencyDecimals(currency)));
}

/**
 * Rounds a monetary amount cleanly to its currency precision.
 * @param {number|string} value
 * @param {string} [currency='INR']
 * @returns {number}
 */
function roundMoney(value, currency = 'INR') {
  return fromMinorUnits(toMinorUnits(value, currency), currency);
}

/**
 * Exact addition of two major-unit amounts in integer minor units.
 */
function addMoney(a, b, currency = 'INR') {
  return fromMinorUnits(toMinorUnits(a, currency) + toMinorUnits(b, currency), currency);
}

/**
 * Exact subtraction (a - b) in integer minor units.
 */
function subtractMoney(a, b, currency = 'INR') {
  return fromMinorUnits(toMinorUnits(a, currency) - toMinorUnits(b, currency), currency);
}

/**
 * Exact sum of an array of major-unit amounts using integer minor units.
 * Avoids cumulative floating-point drift across thousands of transactions.
 *
 * @param {Array<number|string>} values
 * @param {string} [currency='INR']
 * @returns {number}
 */
function sumMoney(values = [], currency = 'INR') {
  let totalMinor = 0;
  for (let i = 0; i < values.length; i += 1) {
    totalMinor += toMinorUnits(values[i], currency);
    if (!Number.isSafeInteger(totalMinor)) throw new RangeError('Monetary total exceeds safe integer range.');
  }
  return fromMinorUnits(totalMinor, currency);
}

module.exports = {
  currencyDecimals,
  currencyFactor,
  toMinorUnits,
  fromMinorUnits,
  roundMoney,
  addMoney,
  subtractMoney,
  sumMoney,
};
