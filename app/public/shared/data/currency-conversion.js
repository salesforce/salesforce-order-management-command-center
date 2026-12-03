/* Copyright (c) 2026, Salesforce, Inc. SPDX-License-Identifier: Apache-2.0 */
import { currencyConversion } from '../currency-conversion.js';

export const CURRENCY_RATES_QUERY = 'SELECT IsoCode, ConversionRate, IsCorporate FROM CurrencyType';

// A fresh rate snapshot per report refresh, scoped to this runtime's org and user.
// CurrencyType exists only for multi-currency orgs. Include inactive currencies used by old orders.
export async function reportingCurrencyContext(k) {
  const context = await k.currencyContext();
  if (context.mode === 'single') return context;
  try {
    if (context.mode !== 'multi') throw new Error('Org currency settings unavailable');
    const currencies = await k.soql(CURRENCY_RATES_QUERY);
    return { ...context, reporting: currencyConversion(currencies) };
  } catch {
    return { ...context, reporting: { status: 'unavailable' } };
  }
}
