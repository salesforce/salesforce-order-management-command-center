/* Copyright (c) 2026, Salesforce, Inc. SPDX-License-Identifier: Apache-2.0 */
import { currencyCode, divideMoney, divideMoneyExact, multiplyMoney } from './currency.js';

// Salesforce rates express units of a currency per one corporate currency unit.
export function currencyConversion(currencies) {
  if (currencies.capped) throw new Error('Currency configuration is incomplete');
  const corporate = currencies.filter((r) => r.IsCorporate === true);
  if (corporate.length !== 1 || !currencyCode(corporate[0].IsoCode) || Number(corporate[0].ConversionRate) !== 1)
    throw new Error('Corporate currency unavailable');
  const rates = Object.fromEntries(currencies.filter((r) => currencyCode(r.IsoCode)).map((r) => [r.IsoCode, r.ConversionRate]));
  return { status: 'complete', currency: corporate[0].IsoCode, rates };
}
export function convertMoney(value, source, reporting, exact = false) {
  if (reporting?.status !== 'complete' || !currencyCode(source)) return null;
  if (source === reporting.currency) return multiplyMoney(value, 1);
  const rate = reporting.rates[source];
  if (!Number.isFinite(Number(rate)) || Number(rate) <= 0) return null;
  return exact ? divideMoneyExact(value, rate, reporting.currency) : divideMoney(value, rate);
}
// Only reporting copies are converted. Orders, Service, and the original breakdown stay untouched.
export function convertReportingRows(rows, fields, reporting, options = {}) {
  if (reporting?.status !== 'complete') throw new Error('Corporate currency or exchange rates unavailable');
  return rows.map((row) => {
    const currency = currencyCode(row.CurrencyIsoCode);
    if (!currency && !options.deferUnavailable) throw new Error('Monetary results unavailable: a record currency is missing');
    const copy = { ...row, CurrencyIsoCode: reporting.currency, reportingConverted: currency !== reporting.currency,
      ...(!currency ? { reportingCurrencyMissing: true } : {}) };
    for (const field of fields) {
      if (!Object.hasOwn(row, field)) continue;
      const value = convertMoney(row[field], currency, reporting, options.exact);
      if (value == null && !options.deferUnavailable) throw new Error('Monetary results unavailable: an amount or exchange rate is missing');
      copy[field] = value;
    }
    return copy;
  });
}
