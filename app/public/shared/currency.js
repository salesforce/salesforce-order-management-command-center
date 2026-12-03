/* Copyright (c) 2026, Salesforce, Inc. SPDX-License-Identifier: Apache-2.0 */
// Pure currency operations. No app state, requests, conversion rates or implicit USD fallback.
export const CURRENCY_UNAVAILABLE = 'Currency unavailable';
const formats = new Map();
const codes = new Set(Intl.supportedValuesOf('currency'));
const scales = new Map();
function gcd(a, b) {
  a = a < 0n ? -a : a;
  while (b) [a, b] = [b, a % b];
  return a || 1n;
}
// Internal reporting values retain an exact ratio until the final currency boundary.
class ExactMoney {
  constructor(n, d, currency) {
    const factor = gcd(n, d);
    this.n = n / factor;
    this.d = d / factor;
    this.currency = currency;
  }
  valueOf() { return Number(this.n) / Number(this.d); }
  toString() { return ratioString(this, 18); }
  toJSON() { return ratioString(this, fractionDigits(this.currency)); }
}
function fractionDigits(currency) {
  if (!scales.has(currency)) scales.set(currency, new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits);
  return scales.get(currency);
}
function ratioString(value, scale) {
  const numerator = value.n * 10n ** BigInt(scale), abs = numerator < 0n ? -numerator : numerator;
  const rounded = (abs + value.d / 2n) / value.d;
  return stringOf(numerator < 0n ? -rounded : rounded, scale);
}
function ratio(value, currency) {
  if (value instanceof ExactMoney) return value;
  const parsed = decimal(value);
  return parsed ? new ExactMoney(parsed.n, 10n ** BigInt(parsed.scale), currency) : null;
}
export function divideMoneyExact(value, divisor, currency) {
  const a = ratio(value, currency), b = ratio(divisor, currency);
  return a && b && b.n > 0n ? new ExactMoney(a.n * b.d, a.d * b.n, currency) : null;
}
// Public reports contain decimal strings, never BigInts or internal arithmetic objects.
export function finalizeMoney(value) {
  if (value instanceof ExactMoney) return value.toJSON();
  if (Array.isArray(value)) return value.map(finalizeMoney);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, finalizeMoney(item)]));
  return value;
}
function groupValue(value) {
  if (!(value instanceof ExactMoney)) return { value };
  return { value: value.toJSON(), exactValue: { numerator: String(value.n), denominator: String(value.d) } };
}
function groupAmount(group) {
  if (!group.exactValue) return group.value;
  const { numerator, denominator } = group.exactValue;
  if (!currencyCode(group.currency) || typeof numerator !== 'string' || typeof denominator !== 'string' || !/^-?\d+$/.test(numerator) || !/^[1-9]\d*$/.test(denominator)) return null;
  return new ExactMoney(BigInt(numerator), BigInt(denominator), group.currency);
}
export function currencyCode(value) {
  if (typeof value !== 'string' || !/^[A-Z]{3}$/.test(value)) return null;
  return codes.has(value) ? value : null;
}
export function resolveCurrency(record, context) {
  return (
    currencyCode(record?.CurrencyIsoCode ?? record?.currency) ||
    (context?.mode === 'single' ? currencyCode(context.defaultCurrency) : null)
  );
}
export function currencyFields(fields, enabled) {
  const selected = fields.filter((f) => f !== 'CurrencyIsoCode');
  return enabled ? [...selected, 'CurrencyIsoCode'] : selected;
}
export function formatMoney(amount, currency, options = {}) {
  if (amount == null || amount === '' || !Number.isFinite(Number(amount))) return '—';
  const code = currencyCode(currency);
  if (!code) return CURRENCY_UNAVAILABLE;
  const { locale, mode, ...rest } = options,
    display = mode === 'single' ? 'symbol' : 'code',
    key = JSON.stringify([locale, code, display, rest]);
  if (!formats.has(key))
    formats.set(
      key,
      new Intl.NumberFormat(locale, { ...rest, style: 'currency', currency: code, currencyDisplay: display }),
    );
  return formats
    .get(key)
    .format(amount instanceof ExactMoney ? ratioString(amount, formats.get(key).resolvedOptions().maximumFractionDigits) : amount)
    .replace(/\u00a0/g, ' ');
}
// Salesforce JSON numbers have already passed through its JSON parser. Retain all received
// decimal digits when accumulating, rather than rounding each record to display precision.
function decimal(value) {
  if (value == null || value === '' || !Number.isFinite(Number(value))) return null;
  const match = String(value).match(/^([+-]?)(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i);
  if (!match) return null;
  const [, sign, whole, fraction = '', exponent = '0'] = match;
  const scale = fraction.length - Number(exponent);
  const n = BigInt((sign === '-' ? '-' : '') + whole + fraction);
  return scale < 0 ? { n: n * 10n ** BigInt(-scale), scale: 0 } : { n, scale };
}
function stringOf(n, scale) {
  const sign = n < 0 ? '-' : '',
    digits = (n < 0 ? -n : n).toString().padStart(scale + 1, '0');
  const point = digits.length - scale;
  let end = digits.length;
  while (end > point && digits[end - 1] === '0') end--;
  return sign + digits.slice(0, point) + (end > point ? `.${digits.slice(point, end)}` : '');
}
export function sumMoney(values) {
  const exact = values.find((value) => value instanceof ExactMoney);
  if (exact) return values.reduce((sum, value) => {
    const item = ratio(value, exact.currency);
    return item ? new ExactMoney(sum.n * item.d + item.n * sum.d, sum.d * item.d, exact.currency) : sum;
  }, new ExactMoney(0n, 1n, exact.currency));
  let n = 0n,
    scale = 0;
  for (const value of values) {
    const d = decimal(value);
    if (!d) continue;
    const next = Math.max(scale, d.scale);
    n = n * 10n ** BigInt(next - scale) + d.n * 10n ** BigInt(next - d.scale);
    scale = next;
  }
  return stringOf(n, scale);
}
export function multiplyMoney(value, quantity) {
  if (value instanceof ExactMoney || quantity instanceof ExactMoney) {
    const currency = value?.currency || quantity?.currency, a = ratio(value, currency), b = ratio(quantity, currency);
    return a && b ? new ExactMoney(a.n * b.n, a.d * b.d, currency) : null;
  }
  const a = decimal(value),
    b = decimal(quantity);
  return a && b ? stringOf(a.n * b.n, a.scale + b.scale) : null;
}
// Extra precision is retained through conversion; display rounding happens at the boundary.
export function divideMoney(value, divisor, scale = 18) {
  const a = decimal(value), b = decimal(divisor);
  if (!a || !b || b.n <= 0n) return null;
  const numerator = a.n * 10n ** BigInt(scale + b.scale);
  const denominator = b.n * 10n ** BigInt(a.scale);
  const abs = numerator < 0n ? -numerator : numerator;
  const rounded = (abs + denominator / 2n) / denominator;
  return stringOf(numerator < 0n ? -rounded : rounded, scale);
}
function compareExactMoney(a, b) {
    const x = ratio(a), y = ratio(b);
    if (!x) return y ? 1 : 0;
    if (!y) return -1;
    const difference = x.n * y.d - y.n * x.d;
    if (difference < 0n) return -1;
    return difference > 0n ? 1 : 0;
}
export function compareMoney(a, b) {
  if (a instanceof ExactMoney || b instanceof ExactMoney) return compareExactMoney(a, b);
  const x = decimal(a),
    y = decimal(b);
  if (!x || !y) return x ? -1 : y ? 1 : 0;
  const scale = Math.max(x.scale, y.scale),
    left = x.n * 10n ** BigInt(scale - x.scale),
    right = y.n * 10n ** BigInt(scale - y.scale);
  return left < right ? -1 : left > right ? 1 : 0;
}
export function mergeMoney(results, subtract = false) {
  if (results.some((r) => r?.status !== 'complete')) return { status: 'unavailable', groups: [] };
  const groups = new Map();
  let unavailable = false;
  results.forEach((r, i) =>
    r.groups.forEach((g) => {
      const values = groups.get(g.currency) || [];
      const amount = groupAmount(g);
      if (amount == null) unavailable = true;
      values.push(subtract && i ? multiplyMoney(amount, -1) : amount);
      groups.set(g.currency, values);
    }),
  );
  if (unavailable) return { status: 'unavailable', groups: [] };
  return {
    status: 'complete',
    ...(results.some((r) => r.reportingCurrency) ? {
      reportingCurrency: results.find((r) => r.reportingCurrency).reportingCurrency,
      converted: results.some((r) => r.converted),
      original: mergeMoney(results.map((r) => r.original || {status:'complete',groups:[]}), subtract),
    } : {}),
    excludedCount: results.reduce((s, r) => s + (r.excludedCount || 0), 0),
    groups: [...groups]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([currency, values]) => ({ currency, ...groupValue(sumMoney(values)) })),
  };
}
export function averageMoney(total, count, currency) {
  if (total instanceof ExactMoney) {
    const value = divideMoneyExact(total, count, currency);
    return value && currencyCode(currency) ? ratioString(value, fractionDigits(currency)) : null;
  }
  const d = decimal(total),
    divisor = decimal(count),
    code = currencyCode(currency);
  if (!d || !code || !divisor || divisor.n <= 0n) return null;
  const scale = new Intl.NumberFormat('en', { style: 'currency', currency: code }).resolvedOptions()
    .maximumFractionDigits;
  const numerator = d.n * 10n ** BigInt(scale + divisor.scale),
    denominator = divisor.n * 10n ** BigInt(d.scale);
  const abs = numerator < 0 ? -numerator : numerator;
  const rounded = (abs + denominator / 2n) / denominator;
  return stringOf(numerator < 0 ? -rounded : rounded, scale);
}
export function groupMoney(rows, context, field) {
  const groups = new Map();
  let excludedCount = 0;
  for (const row of rows) {
    const currency = resolveCurrency(row, context),
      value = typeof field === 'function' ? field(row) : row[field];
    if (!currency || !decimal(value)) {
      excludedCount++;
      continue;
    }
    if (!groups.has(currency)) groups.set(currency, []);
    groups.get(currency).push(value);
  }
  return {
    status: 'complete',
    excludedCount,
    groups: [...groups]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([currency, values]) => {
        const value = sumMoney(values);
        return {
          currency,
          orders: values.length,
          ...groupValue(value),
          averageOrderValue: averageMoney(value, values.length, currency),
        };
      }),
  };
}
// Rank one entity against peers using only original amounts in the same currency.
export function rankMoney(rows, context, entityField, amountField, target) {
  const peers = new Map();
  let excludedCount = 0;
  for (const row of rows) {
    const currency = resolveCurrency(row, context),
      entity = row[entityField],
      value = row[amountField];
    if (!currency || !entity || !decimal(value)) {
      excludedCount++;
      continue;
    }
    if (!peers.has(currency)) peers.set(currency, new Map());
    const values = peers.get(currency).get(entity) || [];
    values.push(value);
    peers.get(currency).set(entity, values);
  }
  return {
    status: 'complete',
    excludedCount,
    groups: [...peers]
      .sort(([a], [b]) => a.localeCompare(b))
      .flatMap(([currency, entities]) => {
        if (!entities.has(target)) return [];
        const totals = [...entities].map(([id, values]) => ({ id, value: sumMoney(values) })),
          value = sumMoney(entities.get(target));
        return [
          {
            currency,
            value,
            pos: 1 + totals.filter((r) => compareMoney(r.value, value) > 0).length,
            of: entities.size,
          },
        ];
      }),
  };
}
export function moneyRates(numerator, denominator) {
  if (numerator.status !== 'complete' || denominator.status !== 'complete')
    return { status: 'unavailable', groups: [] };
  const currencies = [...new Set([...numerator.groups, ...denominator.groups].map((r) => r.currency))].sort();
  return {
    status: 'complete',
    groups: currencies.map((currency) => {
      const top = numerator.groups.find((r) => r.currency === currency),
        bottom = denominator.groups.find((r) => r.currency === currency);
      return { currency, rate: bottom && Number(bottom.value) ? Number(top?.value || 0) / Number(bottom.value) : null };
    }),
  };
}
