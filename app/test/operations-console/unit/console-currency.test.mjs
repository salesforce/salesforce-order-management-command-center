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
  currencyTable,
  currencyCsv,
  currencyValues,
  currencyValueHtml,
  currencyComparison,
  tokenPx,
} from '../../../public/operations-console/console-currency.js';
import {
  demoCurrencyPayload,
  DEMO_CHANNELS,
  DEMO_STORES,
} from '../../../public/operations-console/console-demo.js';
import { currencyReports } from '../../../public/operations-console/data/currency-reports.js';
test('currency tables escape names and expose exact monetary exports with currency columns', () => {
  const report = {
    status: 'complete',
    excludedCount: 1,
    sections: [
      {
        currency: 'USD',
        columns: [
          { key: 'name', label: 'Account' },
          { key: 'value', label: 'Spend', money: true },
        ],
        rows: [{ name: '<script>', value: '0.125' }],
      },
    ],
  };
  assert.match(currencyTable(report), /&lt;script&gt;/);
  assert.doesNotMatch(currencyTable(report), /<script>/);
  assert.match(currencyTable(report), /records excluded/);
  assert.deepEqual(currencyCsv(report), {
    cols: ['currency', 'name', 'value'],
    rows: [['USD', '<script>', '0.125']],
  });
  assert.equal(currencyCsv({ status: 'limit-exceeded' }), null);
  assert.match(
    currencyTable({ status: 'limit-exceeded', error: 'Choose a shorter range' }),
    /Choose a shorter range/,
  );
});
test('currency comparisons align by ISO code, never treating an absent prior currency as zero', () => {
  const r = {
    status: 'complete',
    groups: [
      { currency: 'EUR', value: '90' },
      { currency: 'USD', value: '300' },
    ],
    previous: [{ currency: 'USD', value: '100' }],
  };
  assert.match(currencyComparison(r), /EUR: No comparison available/);
  assert.match(currencyComparison(r), /USD: 200%/);
  assert.match(currencyValues(r), /EUR/);
  assert.match(currencyValues(r), /USD/);
});
test('multi-currency demo totals derive from filtered ledger records', async () => {
  const d = await demoCurrencyPayload('dashboard', 'mtd', null, 'multi');
  assert.equal(d.tiles.data.orders.cur, 5);
  assert.equal(
    d.tiles.data.value,
    null,
    'legacy converted monetary totals are not exposed to currency-aware consumers',
  );
  const groups = d.currencyMoney.tiles.orders.original.groups;
  assert.equal(groups.find((r) => r.currency === 'USD').value, '300');
  assert.equal(groups.find((r) => r.currency === 'USD').averageOrderValue, '150');
  assert.equal(groups.find((r) => r.currency === 'EUR').value, '90');
  assert.ok(d.currencyMoney.tiles.orders.original.previous.some((r) => r.currency === 'GBP'));
  assert.ok(
    !groups.some((r) => r.currency === 'GBP'),
    'a prior-only currency does not become a current-period result',
  );
  const web = await demoCurrencyPayload('dashboard', 'mtd', { channel: DEMO_CHANNELS[0][0] }, 'multi');
  assert.equal(web.tiles.data.orders.cur, 3);
  assert.deepEqual(
    web.currencyMoney.tiles.orders.original.groups.map((r) => r.currency),
    ['EUR', 'USD'],
  );
  const other = await demoCurrencyPayload('dashboard', 'mtd', { store: DEMO_STORES[1][0] }, 'multi');
  assert.deepEqual(
    other.currencyMoney.tiles.orders.original.groups.map((r) => r.currency),
    ['CAD', 'JPY'],
  );
});
test('demo distinguishes single, multi-one, excluded, empty and limit states', async () => {
  const gbp = await demoCurrencyPayload('dashboard', 'mtd', null, 'single-gbp');
  assert.deepEqual(gbp.currency, { mode: 'single', defaultCurrency: 'GBP' });
  assert.equal(gbp.currencyMoney.tiles.orders.groups[0].value, '300');
  const one = await demoCurrencyPayload('dashboard', 'mtd', null, 'multi-one');
  assert.equal(one.currency.mode, 'multi');
  assert.deepEqual(
    one.currencyMoney.tiles.orders.original.groups.map((r) => r.currency),
    ['EUR'],
  );
  const unknown = await demoCurrencyPayload('dashboard', 'mtd', null, 'unknown');
  assert.equal(unknown.tiles.data.orders.cur, 7);
  assert.equal(unknown.currencyMoney.tiles.orders.original.excludedCount, 2);
  const empty = await demoCurrencyPayload('dashboard', 'mtd', null, 'empty');
  assert.equal(empty.tiles.data.orders.cur, 0);
  assert.deepEqual(empty.currencyMoney.tiles.orders.groups, []);
  const limit = await demoCurrencyPayload('dashboard', 'mtd', null, 'limit');
  assert.equal(limit.tiles.data.orders.cur, 5);
  assert.equal(limit.currencyMoney.tiles.orders.status, 'limit-exceeded');
  assert.equal(currencyCsv(limit.currencyMoney.panels.pProdRev), null);
});
test('failed prior data or an authorization read does not hide current refunds', async () => {
  const reports = currencyReports({
    moneyRows: async ({ object, where }) => {
      if (object === 'PaymentAuthorization' || (object === 'CreditMemo' && where.includes('2025-12')))
        throw Error('Unavailable source');
      if (where.includes('Balance >')) return [];
      if (object === 'CreditMemo') return [{ CurrencyIsoCode: 'USD', TotalAmount: 5 }];
      if (object === 'Refund') return [{ CurrencyIsoCode: 'USD', Amount: 7, Status: 'Processed' }];
      return [];
    },
  });
  const r = await reports.dashboardMoney(
    { mode: 'multi', defaultCurrency: null },
    { from: '2026-01-01', to: '2026-01-15', prevFrom: '2025-12-01', prevTo: '2025-12-15' },
    { and: () => '' },
  );
  assert.equal(r.tiles.refunds.groups[0].value, '5');
  assert.equal(r.tiles.refunds.previous, null);
  assert.equal(r.panels.pMoney.status, 'unavailable');
  assert.equal(r.panels.pRetOut.status, 'complete');
  assert.equal(r.panels.pRetOut.sections[0].rows[0].value, '7');
});

test('an unscopable financial object fails its dependent panels without failing order totals', async () => {
  const reports = currencyReports({
    moneyRows: async ({ object }) =>
      object === 'OrderSummary' ? [{ Id: '1', CurrencyIsoCode: 'USD', GrandTotalAmount: 100 }] : [],
  });
  const r = await reports.dashboardMoney(
    { mode: 'multi', defaultCurrency: null },
    { from: '2026-01-01', to: '2026-01-02', prevFrom: null, prevTo: null },
    {
      and: (object) => {
        if (object === 'Refund') throw Error('Cannot scope Refund');
        return '';
      },
    },
  );
  assert.equal(r.tiles.orders.groups[0].value, '100');
  assert.equal(r.panels.pMoney.status, 'unavailable');
  assert.equal(r.panels.pRetOut.status, 'unavailable');
});

test('unavailable current revenue has no comparison while an actual zero retains its decline', async () => {
  for (const amount of [null, 0]) {
    const reports = currencyReports({
      moneyRows: async ({ object, where }) =>
        object === 'OrderItemSummary'
          ? [
              {
                CurrencyIsoCode: 'USD',
                Product2Id: 'p',
                QuantityOrdered: 1,
                TotalPrice: where.includes('2025-12') ? 100 : amount,
              },
            ]
          : [],
    });
    const r = await reports.dashboardMoney(
      { mode: 'multi' },
      { from: '2026-01-01', to: '2026-01-15', prevFrom: '2025-12-01', prevTo: '2025-12-15' },
      { and: () => '' },
    );
    const row = r.panels.pProdSum.sections[0].rows[0];
    assert.equal(row.change, amount === null ? 'No comparison available' : '-100%');
    assert.equal(
      currencyComparison({
        groups: [{ currency: 'USD', value: amount }],
        previous: [{ currency: 'USD', value: 100 }],
      }),
      amount === null ? 'USD: No comparison available' : 'USD: -100% (USD 100.00)',
    );
  }
});

test('top returners ranks the ten largest counts per currency with stable ties in display and export', async () => {
  const rows = ['USD', 'EUR'].flatMap((CurrencyIsoCode) =>
    Array.from({ length: 12 }, (_, i) =>
      Array.from({ length: i + 1 }, () => ({
        CurrencyIsoCode,
        AccountId: 'a' + i,
        Account: { Name: 'Account ' + i },
        GrandTotalAmount: 1,
      })),
    ).flat(),
  );
  const reports = currencyReports({
    moneyRows: async ({ object }) => (object === 'ReturnOrder' ? rows : []),
  });
  const { panels } = await reports.dashboardMoney(
    { mode: 'multi' },
    { from: '2026-01-01', to: '2026-01-15' },
    { and: () => '' },
  );
  for (const section of panels.pTopRet.sections) {
    assert.equal(section.rows.length, 10);
    assert.deepEqual(
      section.rows.map((r) => r.returns),
      [12, 11, 10, 9, 8, 7, 6, 5, 4, 3],
    );
  }
  assert.equal(currencyCsv(panels.pTopRet).rows.length, 20);
  assert.equal(currencyCsv(panels.pTopRet).rows[0][2], 12);
});

test('currency record actions use named native buttons inside table cells', () => {
  for (const [key, row, attr] of [
    ['name', { name: 'A < B', accountId: 'a' }, 'data-acct'],
    ['name', { name: 'Product', productId: 'p' }, 'data-prod'],
    ['order', { order: 'Order 1', orderId: 'o' }, 'data-order'],
  ]) {
    const html = currencyTable({
      status: 'complete',
      sections: [{ currency: 'USD', columns: [{ key, label: 'Name' }], rows: [row] }],
    });
    assert.match(html, new RegExp(`<td><button type="button" class="linkbtn" ${attr}=`));
    assert.match(html, /aria-label="Open /);
    assert.doesNotMatch(html, /<tr[^>]*tabindex/);
    assert.doesNotMatch(html, /A < B/);
  }
});

test('financial datasets start together and handle an early failure while order data is still pending', async () => {
  let release;
  const order = new Promise((resolve) => {
    release = resolve;
  });
  const calls = [];
  const reports = currencyReports({
    moneyRows: ({ object, where }) => {
      calls.push({ object, where });
      if (object === 'OrderSummary') return order;
      if (object === 'PaymentAuthorization') return Promise.reject(Error('Unavailable authorization'));
      return Promise.resolve([]);
    },
  });
  const pending = reports.dashboardMoney(
    { mode: 'multi' },
    { from: '2026-01-01', to: '2026-01-15' },
    { and: () => '' },
  );
  await new Promise((resolve) => setImmediate(resolve));
  try {
    for (const object of ['PaymentAuthorization', 'Payment', 'Invoice', 'Refund', 'CreditMemo'])
      assert.ok(
        calls.some((r) => r.object === object),
        object,
      );
    for (const object of ['Invoice', 'CreditMemo'])
      assert.ok(
        calls.some((r) => r.object === object && r.where.includes('Balance >')),
        object + ' balance',
      );
  } finally {
    release([]);
  }
  const result = await pending;
  assert.equal(result.panels.pMoney.status, 'unavailable');
  assert.equal(result.tiles.orders.status, 'complete');
});

test('cards, comparisons and tables use the org mode while CSV keeps currency codes', () => {
  const result = {
    status: 'complete',
    groups: [{ currency: 'GBP', value: '100' }],
    previous: [{ currency: 'GBP', value: '50' }],
  };
  const report = {
    status: 'complete',
    sections: [
      {
        currency: 'GBP',
        totalBalance: '100',
        orders: 1,
        columns: [{ key: 'value', label: 'Spend', money: true }],
        rows: [{ value: '100' }],
      },
    ],
  };
  for (const context of [
    { mode: 'single', defaultCurrency: 'GBP' },
    { mode: 'multi' },
    { mode: 'unknown' },
  ]) {
    const expected = context.mode === 'single' ? '£100.00' : 'GBP 100.00';
    assert.equal(currencyValues(result, 'value', context), expected);
    assert.equal(currencyValueHtml(result, 'value', context), `<div>${expected}</div>`);
    assert.ok(currencyTable(report, context).includes(expected));
    assert.ok(currencyTable(report, context).includes('Open balance: ' + expected));
    assert.ok(
      currencyComparison(result, 'value', context).includes(
        context.mode === 'single' ? '£50.00' : 'GBP 50.00',
      ),
    );
    assert.deepEqual(currencyCsv(report), { cols: ['currency', 'value'], rows: [['GBP', '100']] });
  }
});

test('ordinary and grouped monetary fields read the current org mode without stale formatting', async () => {
  const { money } = await import('../../../public/operations-console/console-kit.js');
  const { S } = await import('../../../public/operations-console/console-state.js');
  const previous = S.currency;
  try {
    for (const mode of ['single', 'multi', 'unknown', 'single']) {
      S.currency = { mode, defaultCurrency: mode === 'single' ? 'GBP' : null };
      assert.equal(money(100, 'GBP'), mode === 'single' ? '£100.00' : 'GBP 100.00');
      assert.equal(
        money({ status: 'complete', groups: [{ currency: 'GBP', value: '100' }] }),
        mode === 'single' ? '£100.00' : 'GBP 100.00',
      );
      assert.equal(money(100), mode === 'single' ? '£100.00' : 'Currency unavailable');
    }
  } finally {
    S.currency = previous;
  }
});

test('currency table sections retain zero balances, escaped headings, row order and native record actions', () => {
  const report = {
    status: 'complete',
    sections: [
      {
        currency: 'GBP',
        totalBalance: '0',
        orders: 2,
        columns: [
          { key: 'name', label: 'Account <name>' },
          { key: 'value', label: 'Balance', money: true },
        ],
        rows: [
          { name: 'A & B', accountId: 'a', value: '-1.25' },
          { name: 'Second', accountId: 'b', value: '0' },
        ],
      },
      {
        currency: 'USD',
        columns: [
          { key: 'order', label: 'Order' },
          { key: 'value', label: 'Balance', money: true },
        ],
        rows: [{ order: 'Order 1', orderId: 'o', value: '2' }],
      },
    ],
  };
  const html = currencyTable(report, { mode: 'multi' });
  assert.match(html, /Open balance: GBP 0\.00 · 2 orders/);
  assert.match(html, /Account &lt;name&gt;/);
  assert.match(html, /aria-label="Open A &amp; B"/);
  assert.match(html, /data-order="o"/);
  assert.ok(html.indexOf('data-acct="a"') < html.indexOf('data-acct="b"'));
  assert.ok(html.indexOf('data-acct="b"') < html.indexOf('data-order="o"'));
  assert.equal((html.match(/Open balance:/g) || []).length, 1);
  assert.match(html, /-GBP 1\.25/);
  assert.match(currencyTable({ status: 'complete', sections: [] }), /No monetary records found/);
});

test('converted KPI amounts have an accessible info bubble without a conversion accordion', async () => {
  const { conversionHint } = await import('../../../public/operations-console/console-currency.js');
  const result = {status:'complete',converted:true,reportingCurrency:'USD',groups:[{currency:'USD',value:'125'}]};
  const html = currencyValueHtml(result,'value',{mode:'multi'},'orders');
  assert.match(html,/USD 125\.00<button/);
  assert.match(html,/class="linkbtn currency-info currency-conversion"/);
  assert.match(html,/aria-describedby="currencyConversionTip"/);
  assert.match(html,/data-currency-info-key="orders:value:USD"/);
  assert.doesNotMatch(html,/<details|<summary/);
  assert.equal(conversionHint({...result,converted:false}),'');
  assert.equal(conversionHint({...result,status:'unavailable'}),'');
  assert.doesNotMatch(currencyValueHtml({...result,groups:[{currency:'USD',value:null}]},'value',{},'orders'),/currency-info/);
});


test('currency tables keep currencies and conversion bubbles in rows without section headings', () => {
  const section = {
    currency: 'USD', columns: [{ key: 'value', label: 'Spend', money: true }],
    rows: [{ value: '100' }, { value: '25' }],
  };
  const original = { status: 'complete', sections: [{ ...section, currency: 'EUR' }] };
  const html = currencyTable({ status: 'complete', converted: true, reportingCurrency: 'USD', sections: [section], original }, { mode: 'multi' });
  const [converted, breakdown] = html.split('<details');
  assert.equal((converted.match(/<tr><td>USD [\d.]+<button/g) || []).length, 2);
  assert.match(converted, /data-currency-info-key="table:USD:1:value"/);
  assert.doesNotMatch(html, /<h3/);
  assert.match(breakdown, /<tr><td>EUR<\/td>/);
  assert.doesNotMatch(breakdown, /currency-info/);
  assert.doesNotMatch(currencyTable(original, { mode: 'multi' }), /currency-info|<h3/);
});


test('reporting CSV explicitly states whether amounts were converted and identifies the exchange-rate basis', () => {
  const sections = [{ currency: 'GBP', columns: [{ key: 'value', money: true }], rows: [{ value: '80' }] }];
  const original = { status: 'complete', sections };
  const report = { ...original, original, reportingCurrency: 'GBP', converted: true };
  const converted = currencyCsv(report);
  assert.equal(converted.cols.at(-1), 'conversion_basis');
  assert.equal(converted.rows[0].at(-1), 'Converted to GBP; corporate currency; current Salesforce exchange rates');
  assert.equal(currencyCsv({ ...report, converted: false }).rows[0].at(-1), 'Original amounts; no currency conversion');
  assert.deepEqual(currencyCsv(original), { cols: ['currency', 'value'], rows: [['GBP', '80']] });
});


test('currencies with the same columns share one table header and retain exact amounts and balances', () => {
  const columns = [{ key: 'value', label: 'Refunded', money: true }];
  const sections = ['CAD', 'EUR', 'GBP', 'JPY', 'USD'].map((currency, index) => ({
    currency, columns, totalBalance: String(index), orders: index + 1, rows: [{ value: String(index) }],
  }));
  const report = { status: 'complete', sections };
  const html = currencyTable(report, { mode: 'multi' });
  assert.equal((html.match(/<table /g) || []).length, 1);
  assert.equal((html.match(/<thead>/g) || []).length, 1);
  assert.equal((html.match(/<tr><td>/g) || []).length, 5);
  assert.equal((html.match(/Open balance:/g) || []).length, 5);
  for (const [index, currency] of ['CAD', 'EUR', 'GBP', 'JPY', 'USD'].entries()) {
    assert.match(html, new RegExp('<tr><td>' + currency + '</td><td>' + currency + ' ' + index));
  }
  const converted = currencyTable({ ...report, sections: [sections[4]], converted: true, reportingCurrency: 'USD', original: report }, { mode: 'multi' });
  assert.equal((converted.match(/<thead>/g) || []).length, 2);
  assert.equal((converted.split('<details')[1].match(/<thead>/g) || []).length, 1);
});


test('each monetary table cell has its own conversion hint while counts and missing amounts do not', () => {
  const report = { status: 'complete', converted: true, reportingCurrency: 'USD', sections: [{
    currency: 'USD', totalBalance: '0', orders: 1,
    columns: [{ key: 'orders', label: 'Orders' }, { key: 'spend', label: 'Spend', money: true }, { key: 'returned', label: 'Returned', money: true }, { key: 'prior', label: 'Prior', money: true }],
    rows: [{ orders: 5, spend: '522.70', returned: '52.27', prior: null }],
  }] };
  const html = currencyTable(report, { mode: 'multi' });
  assert.match(html, /<td>5<\/td><td>USD 522.70<button/);
  assert.match(html, /<td>USD 52.27<button/);
  assert.equal((html.match(/currency-info currency-conversion/g) || []).length, 3);
  assert.match(html, /Open balance: USD 0.00<button/);
  assert.doesNotMatch(currencyTable({ ...report, converted: false }, { mode: 'multi' }), /currency-info/);
});


test('corporate reporting tables omit the currency column while original breakdowns retain it and CSV stays explicit', () => {
  const original = { status: 'complete', sections: [{ currency: 'EUR', columns: [{ key: 'name', label: 'Account' }, { key: 'value', label: 'Spend', money: true }], rows: [{ name: 'A', value: '80' }] }] };
  for (const converted of [true, false]) {
    const report = { ...original, reportingCurrency: 'USD', converted, original, sections: [{ ...original.sections[0], currency: 'USD', rows: [{ name: 'A', value: '100' }] }] };
    const [main, breakdown] = currencyTable(report, { mode: 'multi' }).split('<details');
    assert.doesNotMatch(main, /<th>Currency<\/th>|<td>USD<\/td>/);
    assert.match(main, /<tr><td>A<\/td><td>USD 100.00/);
    assert.equal(main.includes('currency-info'), converted);
    assert.match(breakdown, /<th>Currency<\/th>/);
    assert.match(breakdown, /<tr><td>EUR<\/td><td>A<\/td><td>EUR 80.00<\/td>/);
    assert.equal(currencyCsv(report).cols[0], 'currency');
    assert.equal(currencyCsv(report.original).cols[0], 'currency');
  }
});
test('the conversion hint reads a size token in px whether it is declared in rem or px', () => {
  assert.equal(tokenPx('0.5rem', 16), 8);
  assert.equal(tokenPx(' 0.5rem', 20), 10);
  assert.equal(tokenPx('8px'), 8);
  assert.equal(tokenPx(''), 0);
  assert.equal(tokenPx('var(--x)'), 0);
});
