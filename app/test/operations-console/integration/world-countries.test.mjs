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
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCore } from '../../../public/operations-console/data/core.js';
import { fakeOrg, SCHEMA } from '../../support/fake-org.mjs';
import { countryPath } from '../../../public/shared/data/map-address.js';
const f = (...names) => names.map((name) => ({ name }));
const schema = {
  OrderDeliveryGroupSummary: [...SCHEMA.OrderDeliveryGroupSummary, ...f('DeliverToCountry')],
  OrderSummary: [...SCHEMA.OrderSummary, ...f('BillingCountry')],
  Account: [...SCHEMA.Account, ...f('BillingCountry')],
  FulfillmentOrder: [...SCHEMA.FulfillmentOrder, ...f('FulfilledToState', 'FulfilledToCountry')],
  Product2: f('Id', 'Name', 'ProductCode'),
};
const pair = [{ s: 'CA', t: 'US', c: 3, o: 4, v: 40, l: 'LOC' }, { s: 'CA', t: 'CA', c: 5, o: 6, v: 60, l: 'LOC' }, { s: null, t: 'MX', c: 7, o: 8, v: 80, l: 'LOC' }];
const org = (queries, more = {}) => fakeOrg({ schema: { ...schema, ...more }, objects: Object.keys({ ...SCHEMA, ...schema, ...more }), queries: [...queries, [/./, []]] });

test('the org country read selects only available Company Information country fields', async () => {
  const route = '/api/console/org-country';
  const withCode = org([[/FROM Organization LIMIT 1$/, [{ CountryCode: ' CA ', Country: ' Canada ' }]]], { Organization: f('Id', 'Country', 'CountryCode', 'Street') });
  assert.deepEqual(await withCode.core.route(route), { code: 'CA', name: 'Canada' });
  assert.deepEqual(withCode.soql(), ['SELECT CountryCode, Country FROM Organization LIMIT 1']);
  const textOnly = org([[/FROM Organization LIMIT 1$/, [{ Country: 'Germany' }]]], { Organization: f('Id', 'Country') });
  assert.deepEqual(await textOnly.core.route(route), { code: null, name: 'Germany' });
  assert.deepEqual(textOnly.soql(), ['SELECT Country FROM Organization LIMIT 1']);
  const missing = org([], { Organization: f('Id', 'DefaultLocaleSidKey') });
  assert.equal(await missing.core.route(route), null);
  assert.deepEqual(missing.soql(), []);
  assert.equal(await org([]).core.route(route), null);
});

test('demand, flows and exceptions retain countries and country-only destinations', async () => {
  const o = org([[/SELECT DeliverToState s,/, pair], [/SELECT FulfilledFromLocationId l,/, pair], [/SELECT OrderSummary.BillingState s,/, pair]]);
  const r = await o.core.route('/api/console?range=7d');
  for (const p of ['demand', 'flows', 'exByState']) {
    assert.equal(r[p].ok, true, r[p].error);
    assert.deepEqual(r[p].data.map((r) => r.country), ['US', 'CA', 'MX'], p);
  }
  assert.match(o.soql().find((q) => q.startsWith('SELECT DeliverToState')), /GROUP BY DeliverToState, DeliverToCountry ORDER BY COUNT\(Id\) DESC LIMIT 500/);
  assert.match(o.soql().find((q) => q.startsWith('SELECT FulfilledFromLocationId')), /GROUP BY FulfilledFromLocationId, FulfilledToState, FulfilledToCountry/);
  assert.match(o.soql().find((q) => q.startsWith('SELECT OrderSummary.BillingState')), /GROUP BY OrderSummary.BillingState, OrderSummary.BillingCountry/);
});

test('customer city/top joins and case summaries never merge matching text across countries', async () => {
  const city = pair.slice(0,2).map((r) => ({ ...r, y: 'Same city' }));
  const top = city.map((r, i) => ({ ...r, a: 'A' + i, nm: 'Account ' + i }));
  const cases = [{ s0: 'CA', t0: 'US', c: 3, cl: false }, { s0: 'CA', t0: 'CA', c: 5, cl: true }, { s0: null, t0: 'MX', c: 7, cl: false }];
  const o = org([[/SELECT BillingState s, BillingCity y, AccountId a/, top], [/SELECT BillingState s, BillingCity y,/, city],
    [/SELECT BillingState s,/, pair], [/SELECT Order_Summary__r.BillingState s0,/, cases]]);
  const r = await o.core.route('/api/console?range=7d');
  assert.equal(r.customers.ok, true, r.customers.error);
  assert.deepEqual(r.customers.data.cities.map((r) => [r.country, r.top[0].id]), [['US','A0'], ['CA','A1']]);
  assert.equal(r.cases.ok, true, r.cases.error);
  assert.deepEqual(r.cases.data.list.map((r) => [r.country,r.n]), [['MX',7], ['CA',5], ['US',3]]);
  const cq = o.soql().find((q) => q.startsWith('SELECT Order_Summary__r.BillingState s0,'));
  assert.match(cq, /Order_Summary__r.BillingCountry t0/);
});

test('country-absent orgs keep their old valid query shapes', async () => {
  const o = fakeOrg({ queries: [[/./, []]] });
  const r = await o.core.route('/api/console?range=7d');
  assert.equal(r.demand.ok, true);
  for (const q of o.soql()) assert.doesNotMatch(q, /BillingCountry|DeliverToCountry|FulfilledToCountry/);
});

test('demand exposes its smaller aggregation cap through panel JSON', async () => {
  const o = org([[/SELECT DeliverToState s,/, Array.from({length:500}, (_,i) => ({ s: 'S' + i, t: 'CA', c: 1 }))]]);
  const r = JSON.parse(JSON.stringify(await o.core.route('/api/console?range=7d')));
  assert.equal(r.demand.capped, true);
});

test('shared inventory fallback groups by country through its in-memory rollup', async () => {
  const o = org([[/FROM Product2 WHERE/, [{ Id: '01t000000000001', Name: 'Product' }]],
    [/FROM FulfillmentOrderLineItem WHERE/, pair.map((r) => ({ ...r, q: r.c, n: 'Location' }))]]);
  const r = await o.core.route('/api/inventory?id=01t000000000001&range=7d');
  assert.deepEqual(r.states.map((r) => [r.key,r.country,r.n]), [['CA','US',3], ['CA','CA',5], [null,'MX',7]]);
  assert.match(o.soql().find((q) => q.includes('FROM FulfillmentOrderLineItem WHERE')), /FulfillmentOrder.FulfilledToCountry/);
});

test('country leaf traversal rejects missing and polymorphic relationship targets', async () => {
  const d = async (o) => ({ fields: new Set(o === 'Order' ? ['ShippingCountry'] : []), to: { Parent: ['Order'], Poly: ['Order','Account'] } });
  assert.equal(await countryPath(d, 'Case', 'Parent.ShippingState'), 'Parent.ShippingCountry');
  assert.equal(await countryPath(d, 'Case', 'Poly.ShippingState'), null);
  assert.equal(await countryPath(d, 'Case', 'Missing.ShippingState'), null);
  assert.equal(await countryPath(d, 'Case', 'BillingState'), null);
});


test('inventory country schema reads start together and preserve destination totals', async () => {
  const base = org([[/FROM Product2 WHERE/, [{ Id: '01t000000000001', Name: 'Product' }]],
    [/FROM FulfillmentOrderLineItem WHERE/, pair.map((r) => ({ ...r, q: r.c, n: 'Location' }))]],
  { OrderItemSummary: [...SCHEMA.OrderItemSummary, { name: 'OrderDeliveryGroupSummaryId', relationshipName: 'OrderDeliveryGroupSummary', referenceTo: ['OrderDeliveryGroupSummary'] }] });
  const started = new Set(), gate = Promise.withResolvers();
  const core = createCore({ instanceUrl: () => 'https://test.my.salesforce.com', request: async (path) => {
    if (/^\/sobjects\/(FulfillmentOrder|OrderDeliveryGroupSummary)\/describe$/.test(path)) {
      started.add(path);
      await gate.promise;
    }
    return base.request(path);
  } });
  const pending = core.route('/api/inventory?id=01t000000000001&range=7d');
  try {
    // Drain the cold inventory setup before inspecting the blocked country traversals.
    await new Promise(setImmediate);
    assert.equal(started.size, 2, 'both country paths begin while responses are blocked');
  } finally { gate.resolve(); }
  const r = await pending;
  assert.deepEqual(r.states.map((r) => [r.key, r.country, r.n]), [['CA','US',3], ['CA','CA',5], [null,'MX',7]]);
});
