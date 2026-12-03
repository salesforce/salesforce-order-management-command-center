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
import { createCore } from '../../../public/operations-console/data/core.js';
import assert from 'node:assert/strict';
import { fakeOrg, SCHEMA } from '../../support/fake-org.mjs';
const currencyOrg = (options) => fakeOrg({ ...options, queries: [[/FROM CurrencyType$/, [
  {IsoCode:'USD',ConversionRate:1,IsCorporate:true},
  {IsoCode:'EUR',ConversionRate:'0.8',IsCorporate:false},
  {IsoCode:'AUD',ConversionRate:'1.6',IsCorporate:false},
]], ...(options.queries || [])] });
const settings = (multiCurrency, defaultCurrencyIsoCode) => ({
  features: { multiCurrency, defaultCurrencyIsoCode },
});
test('single-currency discovery is authoritative and never selects the absent field', async () => {
  const org = currencyOrg({
    gets: [[/^\/connect\/organization$/, settings(false, 'GBP')]],
    queries: [[/./, []]],
  });
  const d = await org.core.route('/api/dashboard?money=record');
  assert.deepEqual(d.currency, { mode: 'single', defaultCurrency: 'GBP' });
  assert.equal(d.currencyMoney, null);
  assert.ok(org.soql().every((q) => !q.includes('CurrencyIsoCode')));
});
test('live multi-currency order totals use original rows instead of aggregate currency labels', async () => {
  const rows = [
    { Id: '1', GrandTotalAmount: 100, CurrencyIsoCode: 'USD' },
    { Id: '2', GrandTotalAmount: 200, CurrencyIsoCode: 'USD' },
    { Id: '3', GrandTotalAmount: 90, CurrencyIsoCode: 'EUR' },
  ];
  const org = currencyOrg({
    schema: { OrderSummary: [...SCHEMA.OrderSummary, { name: 'CurrencyIsoCode' }] },
    gets: [[/^\/connect\/organization$/, settings(true)]],
    queries: [
      [/^SELECT .* FROM OrderSummary WHERE .*ORDER BY Id LIMIT/, rows],
      [/./, []],
    ],
  });
  const d = await org.core.route('/api/dashboard?period=all&money=record');
  assert.equal(d.currency.mode, 'multi');
  assert.ok(
    d.sources.filter((r) => r.panel === 'Currency reporting').every((r) => !/[.]\d{3}Z/.test(r.soql)),
    'SOQL literals omit fractional seconds',
  );
  assert.deepEqual(
    d.currencyMoney.tiles.orders.original.groups.map((r) => [r.currency, r.value, r.averageOrderValue]),
    [
      ['EUR', '90', '90'],
      ['USD', '300', '150'],
    ],
  );
  assert.ok(org.soql().some((q) => /SELECT .*CurrencyIsoCode.* FROM OrderSummary.*ORDER BY Id/.test(q)));
  assert.ok(org.soql().every((q) => (!q.includes('ConversionRate') || q.endsWith('FROM CurrencyType')) && !q.includes('convertCurrency')));
});
test('a failed settings read stays unknown rather than silently becoming USD or single currency', async () => {
  const org = currencyOrg({ queries: [[/./, []]] });
  assert.deepEqual(await org.core.route('/api/currency'), { mode: 'unknown', defaultCurrency: null });
});
test('shared order reads preserve legacy callers and opt in to record currency for Command Console', async () => {
  const id = '1Os000000000001AAA';
  const org = currencyOrg({
    schema: { OrderSummary: [...SCHEMA.OrderSummary, { name: 'CurrencyIsoCode' }] },
    gets: [[/^\/connect\/organization$/, settings(true)]],
    queries: [
      [
        /^SELECT .* FROM OrderSummary WHERE Id = /,
        (q) => [
          {
            Id: id,
            OrderNumber: '1',
            GrandTotalAmount: 90,
            ...(q.includes('CurrencyIsoCode') ? { CurrencyIsoCode: 'EUR' } : {}),
          },
        ],
      ],
      [/./, []],
    ],
  });
  const legacy = await org.core.route(`/api/order/${id}`);
  assert.equal(legacy.order.CurrencyIsoCode, undefined);
  assert.equal(legacy.currency, undefined);
  assert.equal(org.calls.filter((p) => p === '/connect/organization').length, 0);
  const current = await org.core.route(`/api/order/${id}?money=record`);
  assert.equal(current.order.CurrencyIsoCode, 'EUR');
  assert.equal(current.currency.mode, 'multi');
});
test('monetary reads page the real runtime and reject 10,001 records without publishing a partial total', async () => {
  for (const count of [10000, 10001]) {
    const rows = Array.from({ length: count }, (_, i) => ({
      Id: String(i + 1).padStart(18, '0'),
      CurrencyIsoCode: 'USD',
      GrandTotalAmount: 0.1,
    }));
    const org = currencyOrg({
      schema: { OrderSummary: [...SCHEMA.OrderSummary, { name: 'CurrencyIsoCode' }] },
      gets: [[/^\/connect\/organization$/, settings(true)]],
      queries: [
        [
          /^SELECT .* FROM OrderSummary WHERE .*ORDER BY Id LIMIT/,
          (q) => {
            const after = q.match(/Id > '(\d+)'/)?.[1] || '',
              limit = Number(q.match(/LIMIT (\d+)$/)[1]);
            return rows.filter((r) => r.Id > after).slice(0, limit);
          },
        ],
        [/./, []],
      ],
    });
    const d = await org.core.route('/api/dashboard?period=all&money=record');
    if (count === 10000) {
      assert.equal(d.currencyMoney.tiles.orders.groups[0].value, '1000');
      assert.equal(d.currencyMoney.tiles.orders.groups[0].orders, 10000);
    } else {
      assert.equal(d.currencyMoney.tiles.orders.status, 'limit-exceeded');
      assert.equal(d.currencyMoney.tiles.orders.groups, undefined);
    }
    assert.equal(
      d.sources.filter((r) => r.panel === 'Currency reporting' && r.object === 'OrderSummary').length,
      6,
    );
  }
});

test('map spend and customer ranks include geography variants returned separately from grouped SOQL', async () => {
  const orders = [
    {
      Id: '1',
      GrandTotalAmount: 100,
      CurrencyIsoCode: 'USD',
      AccountId: 'a',
      Account: { Name: 'A' },
      BillingState: 'Texas',
      BillingCity: 'Austin',
    },
    {
      Id: '2',
      GrandTotalAmount: 200,
      CurrencyIsoCode: 'USD',
      AccountId: 'a',
      Account: { Name: 'A' },
      BillingState: 'texas',
      BillingCity: 'austin',
    },
    {
      Id: '3',
      GrandTotalAmount: 90,
      CurrencyIsoCode: 'EUR',
      AccountId: 'b',
      Account: { Name: 'B' },
      BillingState: 'TEXAS',
      BillingCity: 'AUSTIN',
    },
  ];
  const org = currencyOrg({
    schema: { OrderSummary: [...SCHEMA.OrderSummary, { name: 'CurrencyIsoCode' }] },
    gets: [[/^\/connect\/organization$/, settings(true)]],
    queries: [
      [/^SELECT .* FROM OrderSummary WHERE .*ORDER BY Id LIMIT/, orders],
      [/^SELECT BillingState s, COUNT_DISTINCT/, [{ s: 'Texas', c: 2, o: 3, v: 0 }]],
      [
        /^SELECT BillingState s, BillingCity y, COUNT_DISTINCT/,
        [{ s: 'Texas', y: 'Austin', c: 2, o: 3, v: 0 }],
      ],
      [/./, []],
    ],
  });
  const data = await org.core.route('/api/console?money=record');
  assert.equal(data.customers.ok, true);
  for (const area of [data.customers.data.states[0], data.customers.data.cities[0]]) {
    assert.deepEqual(area.spend.groups.map((r) => [r.currency,r.value]), [['USD','412.5']]);
    assert.equal(area.orders, 3);
  }
  const top = data.customers.data.cities[0].top;
  assert.equal(top.find((r) => r.id === 'a').spend.groups[0].value, '300');
  assert.equal(top.find((r) => r.id === 'a').orders, 2);
});

for (const route of ['/api/console?money=record', '/api/dashboard?money=record']) {
  test(`${route} starts monetary reads before aggregate reads finish`, async () => {
    let release;
    const gate = new Promise(resolve => {release=resolve;});
    const org=currencyOrg({schema:{OrderSummary:[...SCHEMA.OrderSummary,{name:'CurrencyIsoCode'}]},gets:[[/^\/connect\/organization$/,settings(true)]],queries:[[/./,[]]]});
    let blocked=0, raw=0;
    const core=createCore({instanceUrl:()=> 'https://test.my.salesforce.com',request:async (path,post)=>{
      if(path.startsWith('/query')) {
        const q=decodeURIComponent(path.slice(9));
        if(q.includes('COUNT(')) {blocked++;await gate;}
        if(/ORDER BY Id LIMIT/.test(q))raw++;
      }
      return org.request(path,post);
    }});
    const pending=core.route(route);
    await new Promise(resolve=>setImmediate(resolve));
    try {assert.ok(blocked>0);assert.ok(raw>0,'raw currency reads must not wait for aggregate queries');}
    finally {release();}
    await pending;
  });
}

test('world-map spend keeps identical state and city text in different countries separate', async () => {
  const orders = [
    { Id:'1', GrandTotalAmount:100, CurrencyIsoCode:'USD', AccountId:'a', Account:{Name:'A'}, BillingState:'WA', BillingCity:'Perth', BillingCountry:'US' },
    { Id:'2', GrandTotalAmount:200, CurrencyIsoCode:'AUD', AccountId:'b', Account:{Name:'B'}, BillingState:'WA', BillingCity:'Perth', BillingCountry:'AU' },
  ];
  const org = currencyOrg({
    schema:{OrderSummary:[...SCHEMA.OrderSummary,{name:'CurrencyIsoCode'},{name:'BillingCountry'}]},
    gets:[[/^\/connect\/organization$/,settings(true)]],
    queries:[
      [/^SELECT .* FROM OrderSummary WHERE .*ORDER BY Id LIMIT/, orders],
      [/^SELECT BillingState s, BillingCountry t, COUNT_DISTINCT/, [{s:'WA',t:'US',c:1,o:1,v:0},{s:'WA',t:'AU',c:1,o:1,v:0}]],
      [/^SELECT BillingState s, BillingCity y, BillingCountry t, COUNT_DISTINCT/, [{s:'WA',y:'Perth',t:'US',c:1,o:1,v:0},{s:'WA',y:'Perth',t:'AU',c:1,o:1,v:0}]],
      [/./,[]],
    ],
  });
  const data=await org.core.route('/api/console?money=record');
  assert.equal(data.customers.ok,true);
  for(const areas of [data.customers.data.states,data.customers.data.cities]) {
    assert.deepEqual(areas.find(r=>r.country==='US').spend.groups.map(r=>[r.currency,r.value]), [['USD','100']]);
    assert.deepEqual(areas.find(r=>r.country==='AU').spend.groups.map(r=>[r.currency,r.value]), [['USD','125']]);
  }
  assert.deepEqual(data.customers.data.cities.find(r=>r.country==='US').top.map(r=>r.id),['a']);
  assert.deepEqual(data.customers.data.cities.find(r=>r.country==='AU').top.map(r=>r.id),['b']);
});

test('live reporting converts into corporate currency using current configured rates on refresh', async () => {
  let rate='0.8', rateQueries=0;
  const org=fakeOrg({
    schema:{OrderSummary:[...SCHEMA.OrderSummary,{name:'CurrencyIsoCode'}]},
    gets:[[/^\/connect\/organization$/,settings(true)]],
    queries:[
      [/FROM CurrencyType$/,()=>{rateQueries++;return [{IsoCode:'USD',IsCorporate:true,ConversionRate:1},{IsoCode:'GBP',IsCorporate:false,ConversionRate:rate}];}],
      [/^SELECT .* FROM OrderSummary WHERE .*ORDER BY Id LIMIT/,[{Id:'1',CurrencyIsoCode:'GBP',GrandTotalAmount:100}]],
      [/./,[]],
    ],
  });
  const first=await org.core.route('/api/dashboard?period=all&money=record');
  assert.equal(first.currencyMoney.tiles.orders.groups[0].value,'125');
  assert.equal(first.currencyMoney.tiles.orders.original.groups[0].value,'100');
  rate='0.5';
  const second=await org.core.route('/api/dashboard?period=all&money=record');
  assert.equal(second.currencyMoney.tiles.orders.groups[0].value,'200');
  assert.equal(rateQueries,2);
});
test('denied live rate configuration withholds money without falling back to unconverted totals', async () => {
  const org=fakeOrg({
    schema:{OrderSummary:[...SCHEMA.OrderSummary,{name:'CurrencyIsoCode'}]},
    gets:[[/^\/connect\/organization$/,settings(true)]],
    queries:[[/FROM CurrencyType$/,()=>{throw Error('Insufficient access');}],[/^SELECT .* FROM OrderSummary WHERE .*ORDER BY Id LIMIT/,[{Id:'1',CurrencyIsoCode:'USD',GrandTotalAmount:100}]],[/./,[]]],
  });
  const d=await org.core.route('/api/dashboard?period=all&money=record');
  assert.equal(d.currency.mode,'multi');
  assert.equal(d.currency.reporting.status,'unavailable');
  assert.equal(d.currencyMoney.tiles.orders.status,'unavailable');
  assert.equal(d.currencyMoney.tiles.orders.groups,undefined);
});
test('legacy dashboard and Service reads never request corporate currency rates', async () => {
  const org=fakeOrg({queries:[[/./,[]]]});
  await org.core.route('/api/dashboard?period=all');
  await org.core.route('/api/service/queue?money=record');
  assert.ok(org.soql().every(q=>!q.includes('CurrencyType')));
});

for (const route of ['/api/console?money=record', '/api/dashboard?money=record']) {
  test(`${route} starts independent schema reads while currency rates are pending`, {timeout:5000}, async () => {
    let releaseRates, ratesStarted;
    const gate = new Promise((resolve) => { releaseRates = resolve; });
    const started = new Promise((resolve) => { ratesStarted = resolve; });
    const org = currencyOrg({gets:[[/^\/connect\/organization$/,settings(true)]], queries:[[/./,[]]]});
    let schemaStarted = false;
    const core = createCore({instanceUrl:()=> 'https://test.my.salesforce.com', request:async(path, post)=>{
      if (path === '/sobjects/OrderSummary/describe') schemaStarted = true;
      if (path.startsWith('/query?') && decodeURIComponent(path).includes('FROM CurrencyType')) {
        ratesStarted();
        await gate;
      }
      return org.request(path, post);
    }});
    const pending = core.route(route);
    try {
      await started;
      assert.equal(schemaStarted, true, 'rate latency must not serialize independent schema discovery');
    } finally { releaseRates(); }
    await pending;
  });
}
