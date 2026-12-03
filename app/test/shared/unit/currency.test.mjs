/*
 * Copyright (c) 2026, Salesforce, Inc.
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  currencyCode,
  resolveCurrency,
  formatMoney,
  sumMoney,
  averageMoney,
  groupMoney,
  mergeMoney,
  multiplyMoney,
  compareMoney,
  currencyFields,
  rankMoney,
  moneyRates,
} from '../../../public/shared/currency.js';
import { currencyReads } from '../../../public/shared/data/currency-reads.js';

test('record currencies never inherit another record or personal currency', () => {
  assert.equal(
    resolveCurrency({ CurrencyIsoCode: 'CAD' }, { mode: 'single', defaultCurrency: 'USD' }),
    'CAD',
  );
  assert.equal(resolveCurrency({}, { mode: 'multi', defaultCurrency: 'USD' }), null);
  assert.equal(resolveCurrency({}, { mode: 'single', defaultCurrency: 'GBP' }), 'GBP');
  assert.equal(resolveCurrency({}, { mode: 'unknown' }), null);
  for (const c of ['ZZZ', 'usd', '', null, '<b>USD</b>']) assert.equal(currencyCode(c), null);
});
test('formatting identifies currencies, honors minor units and handles missing data', () => {
  assert.equal(formatMoney(100.25, 'USD', { locale: 'en-US' }), 'USD 100.25');
  assert.equal(formatMoney(100.25, 'CAD', { locale: 'en-US' }), 'CAD 100.25');
  assert.equal(formatMoney(100.25, 'JPY', { locale: 'en-US' }), 'JPY 100');
  assert.equal(formatMoney(0, null), 'Currency unavailable');
  assert.equal(formatMoney(null, 'USD'), '—');
  assert.equal(formatMoney(Infinity, 'USD'), '—');
  assert.equal(
    formatMoney(1, 'USD', { locale: 'en-US', currency: 'EUR', currencyDisplay: 'symbol' }),
    'USD 1.00',
  );
  assert.match(formatMoney(1500, 'EUR', { locale: 'en-US', notation: 'compact' }), /EUR/);
});
test('only confirmed single-currency mode uses symbols and formatter caches keep display modes separate', () => {
  for (const mode of ['single', 'multi', 'unknown', undefined, 'single']) {
    const options = { locale: 'en-US', mode };
    assert.equal(formatMoney(100, 'USD', options), mode === 'single' ? '$100.00' : 'USD 100.00');
    assert.equal(formatMoney(100, 'GBP', options), mode === 'single' ? '£100.00' : 'GBP 100.00');
  }
  assert.equal(formatMoney(0, 'USD', { mode: 'single', locale: 'en-US' }), '$0.00');
  assert.equal(formatMoney(-25, 'GBP', { mode: 'single', locale: 'en-US' }), '-£25.00');
  assert.equal(formatMoney(100.5, 'JPY', { mode: 'single', locale: 'en-US' }), '¥101');
  assert.equal(formatMoney(null, 'GBP', { mode: 'single' }), '—');
  assert.equal(formatMoney(100, null, { mode: 'single' }), 'Currency unavailable');
  assert.equal(formatMoney(100, 'CAD', { mode: 'single', locale: 'en-US' }), 'CA$100.00');
  assert.equal(formatMoney(100, 'GBP', { mode: 'single', locale: 'de-DE' }), '100,00 £');
  assert.match(formatMoney(1500, 'USD', { mode: 'single', locale: 'en-US', notation: 'compact' }), /^\$/);
  assert.match(formatMoney(1500, 'USD', { mode: 'multi', locale: 'en-US', notation: 'compact' }), /^USD/);
  assert.equal(
    formatMoney(100, 'USD', { mode: 'multi', locale: 'en-US', currencyDisplay: 'symbol' }),
    'USD 100.00',
  );
});
test('decimal sums and averages round once without floating point accumulation', () => {
  assert.equal(sumMoney([0.1, 0.2, -0.3]), '0');
  assert.equal(sumMoney(['100.00001', '0.00009', '1e-7']), '100.0001001');
  assert.equal(sumMoney(['1e3', -20]), '980');
  assert.equal(averageMoney('1', 3, 'USD'), '0.33');
  assert.equal(averageMoney('-1.01', 2, 'USD'), '-0.51');
  assert.equal(averageMoney('101', 2, 'JPY'), '51');
  assert.equal(averageMoney('0', 0, 'USD'), null);
  assert.equal(averageMoney('10', 2.5, 'USD'), '4');
  assert.equal(multiplyMoney('0.1', 3), '0.3');
  assert.equal(compareMoney('9007199254740993.01', '9007199254740993.02'), -1);
});
test('decimal output trims only fractional zeros, including long suffixes and cancellation', () => {
  for (const [value, expected] of [
    ['100.000', '100'],
    ['100', '100'],
    ['0.00100', '0.001'],
    ['-120.03000', '-120.03'],
    ['0.000', '0'],
    ['1.25' + '0'.repeat(4096), '1.25'],
  ]) {
    assert.equal(sumMoney([value]), expected);
    assert.equal(multiplyMoney(value, 1), expected);
  }
  assert.equal(sumMoney(['100.0000', '-100']), '0');
});
test('shared currency field selection is opt-in and does not duplicate the field', () => {
  assert.deepEqual(currencyFields(['Id', 'GrandTotalAmount'], false), ['Id', 'GrandTotalAmount']);
  assert.deepEqual(currencyFields(['Id', 'GrandTotalAmount', 'CurrencyIsoCode'], true), [
    'Id',
    'GrandTotalAmount',
    'CurrencyIsoCode',
  ]);
  assert.deepEqual(currencyFields(['Id', 'Name'], true), ['Id', 'Name', 'CurrencyIsoCode']);
});
test('geographic and account totals merge and subtract only within each currency', () => {
  const bag = (currency, value) => ({ status: 'complete', excludedCount: 0, groups: [{ currency, value }] });
  assert.deepEqual(mergeMoney([bag('USD', '0.1'), bag('USD', '0.2'), bag('EUR', '90')]).groups, [
    { currency: 'EUR', value: '90' },
    { currency: 'USD', value: '0.3' },
  ]);
  assert.deepEqual(mergeMoney([bag('USD', '100'), bag('USD', '25')], true).groups, [
    { currency: 'USD', value: '75' },
  ]);
  assert.equal(mergeMoney([bag('USD', '100'), { status: 'unavailable' }]).status, 'unavailable');
});
test('PRD totals exclude unidentified money while keeping independent counts possible', () => {
  const rows = [
    [100, 'USD'],
    [200, 'USD'],
    [90, 'EUR'],
    [10, null],
    [null, 'CAD'],
  ].map(([GrandTotalAmount, CurrencyIsoCode]) => ({ GrandTotalAmount, CurrencyIsoCode }));
  assert.deepEqual(groupMoney(rows, { mode: 'multi' }, 'GrandTotalAmount'), {
    status: 'complete',
    excludedCount: 2,
    groups: [
      { currency: 'EUR', orders: 1, value: '90', averageOrderValue: '90' },
      { currency: 'USD', orders: 2, value: '300', averageOrderValue: '150' },
    ],
  });
});
test('org settings coalesce, remain isolated, reset and retry failed reads', async () => {
  let calls = 0,
    org = 'one',
    fail = false;
  const r = currencyReads({
    instanceUrl: () => org,
    api: async () => {
      calls++;
      if (fail) throw Error('offline');
      return { features: { multiCurrency: false, defaultCurrencyIsoCode: 'GBP' } };
    },
  });
  const [a, b] = await Promise.all([r.currencyContext(), r.currencyContext()]);
  assert.deepEqual(a, { mode: 'single', defaultCurrency: 'GBP' });
  assert.deepEqual(a, b);
  assert.equal(calls, 1);
  org = 'two';
  await r.currencyContext();
  assert.equal(calls, 2);
  r.resetCurrency();
  fail = true;
  assert.equal((await r.currencyContext()).mode, 'unknown');
  fail = false;
  assert.equal((await r.currencyContext()).mode, 'single');
  assert.equal(calls, 4);
});
test('bounded reads retain the exact limit and reject truncated or over-limit data', async () => {
  let rows = Array.from({ length: 10000 }, (_, i) => ({ Id: String(i) }));
  const r = currencyReads({
    readDescribe: async () => ({}),
    pick: async (_, f) => f.filter((x) => x !== 'CurrencyIsoCode'),
    allRows: async (f, o, w, max) => {
      assert.equal(max, 10001);
      assert.ok(!f.includes('CurrencyIsoCode'));
      return rows;
    },
  });
  assert.equal(
    (await r.moneyRows({ object: 'OrderSummary', fields: ['GrandTotalAmount'], where: 'Id != null' })).length,
    10000,
  );
  rows.push({ Id: 'last' });
  await assert.rejects(r.moneyRows({ object: 'OrderSummary', fields: [] }), /shorter date range/);
  rows = Object.assign([], { capped: true });
  await assert.rejects(r.moneyRows({ object: 'OrderSummary', fields: [] }), /shorter date range/);
});
test('optional related fields are checked against their target schema before reading money', async () => {
  let selected;
  const root = {
    fields: new Set(['Id', 'GrandTotalAmount', 'CurrencyIsoCode']),
    to: { Account: ['Account'] },
  };
  const account = { fields: new Set(['Name']), to: {} };
  const r = currencyReads({
    readDescribe: async (o) => (o === 'Account' ? account : root),
    pick: async (_, fields) => fields,
    allRows: async (fields) => {
      selected = fields;
      return [];
    },
  });
  await r.moneyRows({
    object: 'OrderSummary',
    fields: ['GrandTotalAmount', 'Account.Name', 'Account.IsPersonAccount'],
    where: 'Id != null',
  });
  assert.ok(selected.includes('Account.Name'));
  assert.ok(!selected.includes('Account.IsPersonAccount'));
});

test('peer ranks, ties and return percentages stay within their source currencies', () => {
  const rows = [
    ['a', 'USD', 50],
    ['a', 'USD', 50],
    ['b', 'USD', 100],
    ['a', 'EUR', 9],
    ['b', 'EUR', 90],
    ['c', null, 1000],
  ].map(([owner, CurrencyIsoCode, total]) => ({ owner, CurrencyIsoCode, total }));
  const context = { mode: 'multi', defaultCurrency: null };
  assert.deepEqual(rankMoney(rows, context, 'owner', 'total', 'a'), {
    status: 'complete',
    excludedCount: 1,
    groups: [
      { currency: 'EUR', value: '9', pos: 2, of: 2 },
      { currency: 'USD', value: '100', pos: 1, of: 2 },
    ],
  });
  const numerator = groupMoney(
    [
      { CurrencyIsoCode: 'USD', amount: 25 },
      { CurrencyIsoCode: 'EUR', amount: 9 },
      { CurrencyIsoCode: 'CAD', amount: 1 },
    ],
    context,
    'amount',
  );
  const denominator = groupMoney(
    [
      { CurrencyIsoCode: 'USD', amount: 100 },
      { CurrencyIsoCode: 'EUR', amount: 90 },
    ],
    context,
    'amount',
  );
  assert.deepEqual(moneyRates(numerator, denominator).groups, [
    { currency: 'CAD', rate: null },
    { currency: 'EUR', rate: 0.1 },
    { currency: 'USD', rate: 0.25 },
  ]);
});
