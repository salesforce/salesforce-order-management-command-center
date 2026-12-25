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
// Find a customer (/api/cs/find) and spend by year (/api/cs/years), against the fake org. The point is scale: exact lookups
// use = on indexed fields, names and phones go to the search index, and nothing scans with LIKE '%…' unless the search index
// is missing (and then the answer says so).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeOrg, SCHEMA as ORG } from "../../support/fake-org.mjs";
import { classifyQuery } from "../../../public/composition/om-core.js";

const ref = (name, relationshipName, ...referenceTo) => ({ name, relationshipName, referenceTo });
const f = (...names) => names.map((name) => ({ name }));
const id18 = (p, n) => p + String(n).padStart(18 - p.length, '0');
const A1 = id18('001', 1), A2 = id18('001', 2), A3 = id18('001', 3), OS1 = id18('1Os', 1);
const SCHEMA = {
  Account: [...f('Id', 'Name', 'IsPersonAccount', 'PersonEmail', 'Phone', 'PersonMobilePhone', 'BillingCity', 'BillingState', 'BillingPostalCode')],
  Contact: [...f('Id', 'Name', 'Email', 'Phone', 'MailingPostalCode', 'MailingCity', 'IsPersonAccount'), ref('AccountId', 'Account', 'Account')],
};
const ACCOUNTS = [
  { Id: A1, Name: 'Avery Chen', IsPersonAccount: true, PersonEmail: 'avery.chen@example.com', Phone: '(512) 555-0110', BillingCity: 'Austin', BillingState: 'TX', BillingPostalCode: '78704' },
  { Id: A2, Name: 'Jennifer Smith', IsPersonAccount: true, PersonEmail: 'jen.smith@gmail.com', Phone: '(303) 555-0142', BillingCity: 'Denver', BillingState: 'CO', BillingPostalCode: '80205' },
  { Id: A3, Name: 'Jennifer Smith', IsPersonAccount: true, PersonEmail: 'jsmith@outlook.com', Phone: '(206) 555-0177', BillingCity: 'Seattle', BillingState: 'WA', BillingPostalCode: '98101' },
];
const byIds = (q) => ACCOUNTS.filter((a) => q.includes(`'${a.Id}'`));
// Everything after the lookup itself: the accounts, their order counts, open cases and exceptions, and the newest order.
const after = [
  [/FROM Account WHERE Id IN/, byIds],
  [/COUNT\(Id\) n, MAX\(OrderedDate\) l FROM OrderSummary/, (q) => byIds(q).map((a, i) => ({ a: a.Id, n: 3 + i, l: `2026-10-0${i + 1}T10:00:00.000+0000` }))],
  [/FROM OrderSummary WHERE AccountId IN .* LAST_N_DAYS:90/, (q) => byIds(q).filter((a) => a.Id !== A3).map((a) => ({ a: a.Id }))],
  [/FROM Case WHERE AccountId IN .* IsClosed = false/, (q) => byIds(q).filter((a) => a.Id === A2).map((a) => ({ a: a.Id, n: 1 }))],
  [/FROM ProcessException/, []],
  [/FROM OrderSummary WHERE AccountId = '\w+' ORDER BY OrderedDate DESC NULLS LAST LIMIT 1/, [{ Id: OS1, OrderNumber: '00035800', OrderedDate: '2026-10-10T10:00:00.000+0000', GrandTotalAmount: 317.16 }]],
  [/FROM OrderItemSummary WHERE OrderSummaryId/, [{ Name: 'Summit rain shell', TypeCode: 'Product' }, { Name: 'Merino tee', TypeCode: 'Product' }]],
];
const org = (queries = [], search = null) => fakeOrg({ schema: SCHEMA, queries: [...queries, ...after], search });
// No lookup may lead with a wildcard: that's a scan of every row.
const scans = (qs) => qs.filter((q) => /LIKE '%/.test(q));

test('what an agent typed decides the lookup', () => {
  const k = (q) => classifyQuery(q).kind;
  assert.equal(k('avery.chen@example.com'), 'email');
  assert.equal(k('avery.chen@'), 'partial-email');
  assert.equal(k('00035800'), 'number');
  assert.equal(k('order 35800'), 'order');
  assert.deepEqual(classifyQuery('Case #1042'), { kind: 'case', value: '1042' });
  assert.equal(k('78704'), 'zip');
  assert.deepEqual(classifyQuery('(512) 555-0110'), { kind: 'phone', value: '5125550110' });
  assert.equal(k('5125550110'), 'phone');
  assert.equal(k('Jennifer Smith'), 'name');
  assert.equal(k('Siobhán O’Brien'), 'name');
  assert.equal(k('smith 512'), 'text');
  assert.equal(k('  '), 'empty');
});

test('customer searches clean controls before classification and retain SOSL escaping', async () => {
  for (const code of [...Array(32).keys(), 127]) {
    const control = String.fromCharCode(code);
    assert.deepEqual(classifyQuery(`Mary${control}Jane`), { kind: 'name', value: 'Mary Jane' });
    assert.deepEqual(classifyQuery(`${control}Avery@Example.com${control}`), { kind: 'email', value: 'avery@example.com' });
  }
  let asked;
  const o = org([], (q) => { asked = q; return []; });
  await o.core.route(`/api/cs/find?q=${encodeURIComponent('Mary;Jane\u0000+Smith')}`);
  assert.ok(asked.startsWith('FIND {Mary Jane \\+Smith} IN ALL FIELDS'), asked);
  assert.equal(classifyQuery('x'.repeat(100)).value.length, 80);
});

test('an email is an exact match on the indexed Contact.Email, with the quote escaped', async () => {
  const o = org([[/FROM Contact WHERE Email = /, [{ AccountId: A1, Email: 'avery.chen@example.com' }]]]);
  const r = await o.core.route(`/api/cs/find?q=${encodeURIComponent("Avery.Chen@Example.com")}`);
  assert.equal(r.via, 'exact');
  assert.equal(r.total, 1);
  assert.deepEqual([r.rows[0].accountId, r.rows[0].matched, r.rows[0].zip], [A1, 'Email', '78704']);
  assert.deepEqual(r.rows[0].latest, { id: OS1, number: '00035800', at: '2026-10-10T10:00:00.000+0000', total: 317.16, items: ['Summit rain shell', 'Merino tee'] });
  assert.ok(o.soql().some((q) => q.includes("WHERE Email = 'avery.chen@example.com'")));
  assert.deepEqual(scans(o.soql()), []);
  assert.deepEqual(o.sosl(), []);
  const q2 = org([[/FROM Contact WHERE Email = /, []]]);
  await q2.core.route(`/api/cs/find?q=${encodeURIComponent("o'brien@example.com")}`);
  assert.ok(q2.soql().some((q) => q.includes("Email = 'o\\'brien@example.com'")));
});

test('an order number matches OrderNumber exactly, padded or not, and points at the order', async () => {
  const o = org([[/FROM OrderSummary WHERE OrderNumber IN/, [{ Id: OS1, OrderNumber: '00035800', AccountId: A1 }]], [/FROM Case WHERE CaseNumber IN/, []]]);
  const r = await o.core.route('/api/cs/find?q=35800');
  assert.equal(r.kind, 'zip'); // five digits: a short order number, else a ZIP code
  assert.deepEqual([r.rows[0].accountId, r.rows[0].matched, r.rows[0].orderId], [A1, 'Order 00035800', OS1]);
  assert.ok(o.soql().some((q) => q.includes("OrderNumber IN ('35800', '00035800')")));
  assert.deepEqual(scans(o.soql()), []);
});

test('five digits that are no order or case number ask for a name instead of scanning ZIP codes', async () => {
  const o = org([[/FROM OrderSummary WHERE OrderNumber IN/, []], [/FROM Case WHERE CaseNumber IN/, []]]);
  const r = await o.core.route('/api/cs/find?q=78704');
  assert.deepEqual([r.kind, r.total, r.rows], ['zip', 0, []]);
  assert.ok(!o.soql().some((q) => /BillingPostalCode/.test(q)));
});

test('a name goes to the search index with the clues in its WHERE, most recent shopper first', async () => {
  let asked = null;
  const o = org([], (q) => { asked = q; return [{ attributes: { type: 'Account' }, Id: A2 }, { attributes: { type: 'Account' }, Id: A3 }, { attributes: { type: 'Contact' }, AccountId: A3, Name: 'Jennifer Smith' }]; });
  const r = await o.core.route('/api/cs/find?q=Jennifer%20Smi&zip=80&domain=gmail.com');
  assert.equal(r.via, 'index');
  assert.match(asked, /^FIND \{Jennifer Smi\*\} IN NAME FIELDS RETURNING Account\(Id WHERE Id != null AND BillingPostalCode LIKE '80%' AND PersonEmail LIKE '%@gmail.com%' LIMIT 201\)/);
  assert.match(asked, /Contact\(AccountId, Name, Email WHERE AccountId != null AND IsPersonAccount = false AND MailingPostalCode LIKE '80%' AND Email LIKE '%@gmail.com%' LIMIT 201\)/);
  assert.deepEqual(r.rows.map((x) => x.accountId), [A3, A2]); // A3 ordered more recently
  assert.deepEqual([r.total, r.more, r.rows[0].latest], [2, false, undefined]);
  assert.deepEqual(scans(o.soql()), []);
});

test('one character is not a search: no index call and no scan', async () => {
  const o = org([], () => { throw new Error('should not search'); });
  const r = await o.core.route('/api/cs/find?q=a');
  assert.deepEqual([r.short, r.total], [true, 0]);
  assert.deepEqual([o.sosl(), o.soql()], [[], []]);
});

test('a search index error is shown, not turned into a scan', async () => {
  const o = org([], () => { throw Object.assign(new Error('INVALID_SEARCH'), { httpStatus: 400 }); });
  await assert.rejects(o.core.route('/api/cs/find?q=Smith'), /INVALID_SEARCH/);
  assert.deepEqual(scans(o.soql()), []);
});

test('the search term is escaped for SOSL', async () => {
  let asked = null;
  const o = org([], (q) => { asked = q; return []; });
  await o.core.route(`/api/cs/find?q=${encodeURIComponent('Mary-Jane')}`);
  assert.match(asked, /^FIND \{Mary\\-Jane\*\} IN NAME FIELDS/);
});

test('a phone goes to the search index as digits, which ignores formatting', async () => {
  let asked = null;
  const o = org([], (q) => { asked = q; return [{ attributes: { type: 'Account' }, Id: A1 }]; });
  const r = await o.core.route(`/api/cs/find?q=${encodeURIComponent('(512) 555-0110')}`);
  assert.match(asked, /^FIND \{5125550110\} IN PHONE FIELDS/);
  assert.deepEqual([r.via, r.rows[0].matched], ['index', 'Phone']);
});

test('without a search index, a name falls back to a Name prefix and a phone to a scan, and says which', async () => {
  const name = org([[/FROM Account WHERE \(Name LIKE 'Jennifer Smith%'\)/, [{ Id: A2 }]], [/FROM Contact WHERE AccountId != null AND IsPersonAccount = false AND \(Name LIKE 'Jennifer Smith%'\)/, []]]);
  const r = await name.core.route('/api/cs/find?q=Jennifer%20Smith');
  assert.deepEqual([r.via, r.total], ['prefix', 1]);
  assert.deepEqual(scans(name.soql()), []);
  const phone = org([[/FROM Account WHERE \(Phone LIKE '%555%0110' OR PersonMobilePhone LIKE '%555%0110'\)/, [{ Id: A1 }]], [/FROM Contact WHERE .*Phone LIKE '%555%0110'/, []]]);
  const p = await phone.core.route('/api/cs/find?q=5125550110');
  assert.deepEqual([p.via, p.total], ['scan', 1]);
});

test('more than 200 matches says so; ordered lately and open issues filter what was found', async () => {
  const many = Array.from({ length: 201 }, (_, i) => ({ attributes: { type: 'Account' }, Id: i < 3 ? ACCOUNTS[i].Id : id18('001', 100 + i) }));
  const o = org([], () => many);
  const r = await o.core.route('/api/cs/find?q=Smith');
  assert.deepEqual([r.more, r.total, r.rows.length], [true, 3, 3]); // the fake org only has three of them
  const recent = await org([], () => many).core.route('/api/cs/find?q=Smith&recent=1');
  assert.deepEqual(recent.rows.map((x) => x.accountId).sort(), [A1, A2].sort());
  const open = await org([], () => many).core.route('/api/cs/find?q=Smith&open=1');
  assert.deepEqual(open.rows.map((x) => [x.accountId, x.openCases]), [[A2, 1]]);
});

test('one account by Id, for the identity check after picking from a list', async () => {
  const o = org();
  const r = await o.core.route(`/api/cs/find?account=${A1}`);
  assert.deepEqual([r.kind, r.total, r.rows[0].name, r.rows[0].latest.number], ['account', 1, 'Avery Chen', '00035800']);
  await assert.rejects(o.core.route('/api/cs/find?account=nope'), /Bad Id/);
});

test('spend by year: one grouped query that leaves cancelled orders out', async () => {
  const o = fakeOrg({ queries: [[/CALENDAR_YEAR/, [{ y: 2025, n: 4, a: 812.5 }, { y: 2026, n: 2, a: 330 }]]] });
  const r = await o.core.route(`/api/cs/years/${A1}`);
  assert.deepEqual(r.years, [{ year: 2025, orders: 4, amount: 812.5 }, { year: 2026, orders: 2, amount: 330 }]);
  assert.match(o.soql()[0], /GROUP BY CALENDAR_YEAR\(OrderedDate\)/);
  assert.match(o.soql()[0], /Status NOT IN \('Canceled', 'Cancelled'\)/);
});

test('delivery estimates come from Order Management’s Estimate Delivery Date API, one call per carrier, earliest to latest arrival', async () => {
  const CART = id18('0a6', 1), WS = id18('0ZE', 1), M1 = id18('2Dm', 1), M2 = id18('2Dm', 2), M3 = id18('2Dm', 3);
  const schema = {
    DeliveryEstimationSetup: [...f('Id', 'Name', 'ExternalReference', 'IsEnabled'), ref('ChannelId', 'Channel', 'SalesChannel', 'WebStore')],
    OrderDeliveryMethod: [...f('Id', 'Name'), ref('ShippingCarrierMethodId', 'ShippingCarrierMethod', 'ShippingCarrierMethod')],
    CartItem: [...f('Id', 'Sku', 'Quantity', 'Type'), ref('CartId', 'Cart', 'WebCart'), ref('Product2Id', 'Product2', 'Product2')],
    CartDeliveryGroup: [...f('Id', 'DeliverToCountry', 'DeliverToState', 'DeliverToCity', 'DeliverToPostalCode'), ref('CartId', 'Cart', 'WebCart')],
    WebStore: [...f('Id', 'Name')] };
  const method = (carrier, ref, day, max = day) => ({ shippingCarrier: carrier, shippingCarrierMethod: ref, estimatedDeliveryDate: { min: `2026-10-${day}T23:00:00`, max: `2026-10-${max}T23:00:00`, success: true },
    estimatedShipDate: { min: '2026-10-13T20:00:00' }, orderCutoffTime: '2026-10-13T16:00:00' });
  const o = fakeOrg({ schema, objects: Object.keys(schema), queries: [
    // The store's own setup (its Channel is the WebStore) wins over one that's only named like it.
    [/FROM DeliveryEstimationSetup WHERE IsEnabled = true/, [{ Name: 'Alpine', ExternalReference: 'named', IsEnabled: true }, { Name: 'Storefront', ExternalReference: 'alpine', IsEnabled: true, ChannelId: WS, Channel: { Name: 'Alpine' } }]],
    [/FROM WebStore WHERE Id/, [{ Name: 'Alpine' }]],
    [/FROM OrderDeliveryMethod WHERE Id IN .* ShippingCarrierMethodId != null/, [{ Id: M1, ShippingCarrierMethod: { ExternalReference: '002', ShippingCarrier: { ExternalReference: 'ups' } } },
      { Id: M2, ShippingCarrierMethod: { ExternalReference: '004', ShippingCarrier: { ExternalReference: 'fedex' } } }]],
    [/FROM CartItem WHERE CartId/, [{ Sku: null, Quantity: 2, Type: 'Product', Product2: { StockKeepingUnit: '6010018-12' } }]],
    [/FROM CartDeliveryGroup WHERE CartId/, [{ DeliverToCountry: 'US', DeliverToState: 'FL', DeliverToCity: 'Deerfield Beach', DeliverToPostalCode: '33442' }]]],
    posts: [[/^\/commerce\/delivery\/estimation-setup\/alpine\/estimate\/estimate-date$/, (b) => b.shippingCarrier.externalReference === 'ups'
      ? { deliveryEstimates: [{ deliveryEstimateGroup: [{ location: '0240', shippingMethods: [method('ups', '002', 20)] }] }, { deliveryEstimateGroup: [{ location: '0064', shippingMethods: [method('ups', '002', 15)] }] }] }
      : Promise.reject(Object.assign(new Error('Insufficient inventory for the requested products.'), { httpStatus: 400 }))]] });
  const r = await o.core.route(`/api/cs/estimates?cart=${CART}&store=${WS}&methods=${M1},${M2},${M3}`);
  // Each entry of deliveryEstimates is a plan of its own; the earliest one is shown, not a blend of them.
  assert.deepEqual(r.estimates[M1], { from: '2026-10-15T23:00:00', to: '2026-10-15T23:00:00', shipBy: '2026-10-13T20:00:00', cutoff: '2026-10-13T16:00:00', plans: 2,
    shipments: [{ location: '0064', name: null, skus: [], from: '2026-10-15T23:00:00', to: '2026-10-15T23:00:00', shipBy: '2026-10-13T20:00:00' }] });
  assert.equal(r.estimates[M2], undefined); // FedEx answered with an error
  assert.equal(r.estimates[M3], undefined); // not linked to a carrier method
  assert.deepEqual(r.missing, { [M2]: 'Insufficient inventory for the requested products.', [M3]: 'It isn’t linked to a shipping carrier method.' });
  assert.deepEqual([r.setup, r.note], ['alpine', 'Insufficient inventory for the requested products.']);
  assert.deepEqual(o.bodies[0].products, [{ stockKeepingUnit: '6010018-12', quantity: 2 }]);
  assert.deepEqual(o.bodies[0].deliveryAddress, { country: 'US', state: 'FL', city: 'Deerfield Beach', postalCode: '33442' });
  assert.deepEqual(o.bodies.map((b) => b.shippingCarrier.externalReference).sort(), ['fedex', 'ups']);
  await assert.rejects(o.core.route(`/api/cs/estimates?cart=${CART}&methods=nope`), /Bad Id/);
});

test('a delivery estimate lists its shipments, names where they ship from, and says why a method has no date', async () => {
  const CART = id18('0a6', 1), WS = id18('0ZE', 1), UPS = id18('2Dm', 1), FEDEX = id18('2Dm', 2);
  const schema = {
    DeliveryEstimationSetup: [...f('Id', 'Name', 'ExternalReference', 'IsEnabled'), ref('ChannelId', 'Channel', 'SalesChannel', 'WebStore')],
    OrderDeliveryMethod: [...f('Id', 'Name'), ref('ShippingCarrierMethodId', 'ShippingCarrierMethod', 'ShippingCarrierMethod')],
    CartItem: [...f('Id', 'Sku', 'Quantity', 'Type'), ref('CartId', 'Cart', 'WebCart')], CartDeliveryGroup: [...f('Id', 'DeliverToCountry'), ref('CartId', 'Cart', 'WebCart')],
    WebStore: [...f('Id', 'Name')], Location: [...f('Id', 'Name', 'ExternalReference')] };
  const at = (day) => ({ min: `2026-10-${day}T23:00:00`, max: `2026-10-${day}T23:00:00`, success: true });
  const ups = (day, ship) => ({ shippingCarrier: 'ups', shippingCarrierMethod: '002', estimatedDeliveryDate: at(day), estimatedShipDate: { min: `2026-10-${ship}T19:00:00` }, orderCutoffTime: `2026-10-${ship}T18:00:00` });
  const group = (location, skus, ...methods) => ({ location, productDeliveryEstimations: skus.map(([stockKeepingUnit, quantity]) => ({ stockKeepingUnit, quantity })), shippingMethods: methods });
  const o = fakeOrg({ schema, objects: Object.keys(schema), queries: [
    [/FROM DeliveryEstimationSetup WHERE IsEnabled = true/, [{ Name: 'Alpine', ExternalReference: 'alpine', IsEnabled: true, ChannelId: WS }]],
    [/FROM WebStore WHERE Id/, [{ Name: 'Alpine' }]],
    [/FROM OrderDeliveryMethod WHERE Id IN/, [{ Id: UPS, ShippingCarrierMethod: { ExternalReference: '002', ShippingCarrier: { ExternalReference: 'ups' } } },
      { Id: FEDEX, ShippingCarrierMethod: { ExternalReference: '004', ShippingCarrier: { ExternalReference: 'fedex' } } }]],
    [/FROM CartItem WHERE CartId/, [{ Sku: 'A', Quantity: 30, Type: 'Product' }, { Sku: 'B', Quantity: 1, Type: 'Product' }]], [/FROM CartDeliveryGroup WHERE CartId/, [{ DeliverToCountry: 'US' }]],
    [/FROM Location WHERE ExternalReference IN/, [{ Name: 'Reno NV Warehouse', ExternalReference: 'W001' }, { Name: 'Miami Wynwood', ExternalReference: '0240' }]]],
    posts: [[/estimate-date$/, (b) => (b.shippingCarrier.externalReference === 'ups' ? { deliveryEstimates: [
      // A plan that splits: A from the warehouse, B from a store. The other plan ships all from a store that has too few of A.
      { deliveryGroupId: 1, deliveryEstimateGroup: [group('W001', [['A', 30]], ups(15, 13)), group('0240', [['B', 1]], ups(20, 16))] },
      { deliveryGroupId: 2, deliveryEstimateGroup: [group('0240', [['A', 30], ['B', 1]], ups(22, 16))] }] }
      // The setup knows the stores but not this method: the plans come back without it.
      : { deliveryEstimates: [{ deliveryGroupId: 1, deliveryEstimateGroup: [group('W001', [['A', 30], ['B', 1]])] }] })]] });
  const r = await o.core.route(`/api/cs/estimates?cart=${CART}&store=${WS}&methods=${UPS},${FEDEX}`);
  assert.deepEqual(r.estimates[UPS], { from: '2026-10-15T23:00:00', to: '2026-10-20T23:00:00', shipBy: '2026-10-13T19:00:00', cutoff: '2026-10-13T18:00:00', plans: 2, shipments: [
    { location: 'W001', name: 'Reno NV Warehouse', skus: [{ sku: 'A', quantity: 30 }], from: '2026-10-15T23:00:00', to: '2026-10-15T23:00:00', shipBy: '2026-10-13T19:00:00' },
    { location: '0240', name: 'Miami Wynwood', skus: [{ sku: 'B', quantity: 1 }], from: '2026-10-20T23:00:00', to: '2026-10-20T23:00:00', shipBy: '2026-10-16T19:00:00' }] }, 'all of it by the 20th beats all of it on the 22nd');
  assert.deepEqual(r.missing, { [FEDEX]: 'None of the setup’s locations offers this method. Assign it to them in Delivery Estimation’s location assignments, then sync the setup.' });
  assert.match(o.soql().find((q) => /FROM Location/.test(q)), /ExternalReference IN \('W001', '0240'\)|ExternalReference IN \('0240', 'W001'\)/);
});

test('only the delivery estimate POST joins the read-only list: a setup reference that bends the path is refused before sending', async () => {
  const CART = id18('0a6', 1), M1 = id18('2Dm', 1);
  const schema = {
    DeliveryEstimationSetup: [...f('Id', 'Name', 'ExternalReference', 'IsEnabled')],
    OrderDeliveryMethod: [...f('Id'), ref('ShippingCarrierMethodId', 'ShippingCarrierMethod', 'ShippingCarrierMethod')],
    CartItem: [...f('Id', 'Sku', 'Quantity', 'Type'), ref('CartId', 'Cart', 'WebCart')], CartDeliveryGroup: [...f('Id'), ref('CartId', 'Cart', 'WebCart')] };
  const o = fakeOrg({ schema, objects: Object.keys(schema), queries: [
    [/FROM DeliveryEstimationSetup/, [{ Name: 'X', ExternalReference: '../../actions/standard/deleteCart', IsEnabled: true }]],
    [/FROM OrderDeliveryMethod/, [{ Id: M1, ShippingCarrierMethod: { ExternalReference: '001', ShippingCarrier: { ExternalReference: 'ups' } } }]],
    [/FROM CartItem/, [{ Sku: 'S1', Quantity: 1, Type: 'Product' }]], [/FROM CartDeliveryGroup/, []]],
    posts: [[/./, () => { throw new Error('should not be sent'); }]] });
  const r = await o.core.route(`/api/cs/estimates?cart=${CART}&methods=${M1}`);
  assert.match(r.note, /Refusing to POST/);
  assert.deepEqual(o.bodies, []);
});

test('new-order products come from Order Management’s product search as the customer, priced by its details, with a variation family as one product', async () => {
  const WS = id18('0ZE', 1), ACC = id18('001', 9), P1 = id18('01t', 1), V6 = id18('01t', 6), V12 = id18('01t', 12);
  const OM = `/commerce/order-management/webstores/${WS}/products`;
  const variants = [{ productId: V6, stockKeepingUnit: '6010000-6', unitPrice: 12, listPrice: 0, variationValues: { 'Pack Size': '6 pack' } },
    { productId: V12, stockKeepingUnit: '6010000-12', unitPrice: 22, listPrice: 0, variationValues: { 'Pack Size': '12 pack' } }];
  const asked = [];
  const o = fakeOrg({ gets: [
    [new RegExp(`^${OM}\\?`), (p) => { asked.push(p); return { success: true, errors: [], totalRecordsFound: 4, products: [
      { name: 'Eco Pod, Chai', productClass: 'Simple', stockKeepingUnit: '6010018', image: { url: 'https://img.example/chai.jpg' }, variationAttributeSet: [] },
      { name: 'Chai Post - 6 pack', productClass: 'Variation', stockKeepingUnit: '6010000-6', image: { url: '/cms/delivery/media/MC1?recordId=x&amp;language=en_US' } },
      { name: 'Chai Post - 12 pack', productClass: 'Variation', stockKeepingUnit: '6010000-12' },
      { name: 'Bivy', productClass: 'Simple', stockKeepingUnit: 'BIVY' }] }; }],
    [new RegExp(`^${OM}/([^?]+)\\?effectiveAccountId=${ACC}&`), (p) => {
      asked.push(p);
      const sku = decodeURIComponent(p.match(/products\/([^?]+)/)[1]);
      if (sku === 'BIVY') throw Object.assign(new Error('Price not found.'), { httpStatus: 404 });
      if (sku === '6010018') return { success: true, errors: [], productId: P1, stockKeepingUnit: '6010018', name: 'Eco Pod, Chai', productClass: 'Simple', unitPrice: 11.5, listPrice: 12.99,
        productQuantityRule: { minimum: '2', maximum: '24', increment: '2' }, attributes: [], variants: [] };
      return { success: true, errors: [], productId: V6, stockKeepingUnit: '6010000-6', name: 'Chai Post - 6 pack', productClass: 'Variation', unitPrice: 12, listPrice: null, productQuantityRule: null,
        attributes: [{ apiName: '00N1', label: 'Pack Size', variationAttributeValues: [{ name: '6 pack', value: '6 pack', orderable: true }, { name: '12 pack', value: '12 pack', orderable: false }] }], variants };
    }]] });
  const r = await o.core.route(`/api/cs/products?q=chai&store=${WS}&account=${ACC}`);
  assert.equal(r.source, 'search');
  const [search, ...details] = asked;
  assert.equal(search, `${OM}?searchTerm=chai&effectiveAccountId=${ACC}&page=0&pageSize=12`);
  // One call per simple product, one for the whole variation family, none for the family’s second hit.
  assert.deepEqual(details.map((x) => decodeURIComponent(x.match(/products\/([^?]+)/)[1])).sort(), ['6010000-6', '6010018', 'BIVY']);
  assert.ok(details.every((x) => x.endsWith('&excludeMedia=true')));
  assert.deepEqual(r.list.map((x) => [x.sku, x.parentName, x.price, x.error]), [['6010018', null, 11.5, null], ['6010000-6', 'Chai Post', 12, null], ['BIVY', null, null, 'Price not found.']]);
  assert.deepEqual(r.list[0].rule, { min: 2, max: 24, step: 2 });
  assert.equal(r.list[0].image, 'https://img.example/chai.jpg');
  assert.equal(r.list[1].image, null, 'org-relative CMS images only load from the store’s site');
  assert.deepEqual(r.list[1].options, [{ name: 'Pack Size', values: [{ value: '6 pack', label: '6 pack', orderable: true }, { value: '12 pack', label: '12 pack', orderable: false }] }]);
  assert.deepEqual(r.list[1].variants, [{ productId: V6, sku: '6010000-6', price: 12, listPrice: null, values: { 'Pack Size': '6 pack' } },
    { productId: V12, sku: '6010000-12', price: 22, listPrice: null, values: { 'Pack Size': '12 pack' } }]);
  assert.equal(o.calls.filter((c) => c.startsWith('POST')).length, 0, 'search and details are GETs');
});

test('a B2C Commerce (B2CE) master is one product with options, defaulting to a variant it can be ordered as', async () => {
  const WS = id18('0ZE', 2), ACC = id18('001', 9), M = id18('01t', 1), V6 = id18('01t', 6), V12 = id18('01t', 12), V24 = id18('01t', 24);
  const OM = `/commerce/order-management/webstores/${WS}/products`;
  const master = { success: true, errors: [], productId: M, stockKeepingUnit: '6010018', name: 'Eco Pod, Chai', productClass: null, unitPrice: 11.5, listPrice: 11.5, currencyIsoCode: 'USD',
    attributes: [{ apiName: 'count', label: 'Count', variationAttributeValues: [{ name: '6 Pack', value: '6', orderable: false }, { name: '12 Pack', value: '12', orderable: true }, { name: '24 Pack (Case)', value: '24', orderable: true }] }],
    variants: [{ productId: V6, stockKeepingUnit: '6010018-6', unitPrice: 11.5, listPrice: 11.5, variationValues: { count: '6' } }, { productId: V12, stockKeepingUnit: '6010018-12', unitPrice: 21.5, listPrice: 21.5, variationValues: { count: '12' } },
      { productId: V24, stockKeepingUnit: '6010018-24', unitPrice: 40.5, listPrice: 40.5, variationValues: { count: '24' } }] };
  const o = fakeOrg({ gets: [
    // B2C Commerce masters come back as Simple, with their variation values.
    [new RegExp(`^${OM}\\?`), { success: true, errors: [], products: [{ name: 'Eco Pod, Chai', productClass: 'Simple', stockKeepingUnit: '6010018', variationAttributeSet: [{ apiName: 'count', variationAttributeValues: [{ value: '6' }, { value: '12' }, { value: '24' }] }] },
      { name: 'Eco Pod, Chai 12 Pack', productClass: 'Simple', stockKeepingUnit: '6010018-12' }] }],
    [new RegExp(`^${OM}/6010018(-12)?\\?`), master]] });
  const r = await o.core.route(`/api/cs/products?q=chai&store=${WS}&account=${ACC}`);
  assert.equal(r.list.length, 1, 'the variant found on its own is the same family');
  const [x] = r.list;
  assert.deepEqual([x.productId, x.sku, x.price, x.parentName], [V12, '6010018-12', 21.5, 'Eco Pod, Chai'], 'the first orderable variant, not the master');
  assert.deepEqual(x.variants.map((v) => v.values), [{ Count: '6' }, { Count: '12' }, { Count: '24' }], 'values are keyed by the option’s name');
  assert.deepEqual(x.options[0].values.map((v) => [v.value, v.label, v.orderable]), [['6', '6 Pack', false], ['12', '12 Pack', true], ['24', '24 Pack (Case)', true]]);
});

test('a B2C Commerce variant Salesforce has no product for can’t go in a cart: a family starts at one it has, and one with none says so', async () => {
  const WS = id18('0ZE', 2), ACC = id18('001', 9), M = id18('01t', 1), V12 = id18('01t', 12);
  const OM = `/commerce/order-management/webstores/${WS}/products`;
  const values = (...vs) => vs.map((v) => ({ name: v, value: v, orderable: true }));
  // Order Management lists every variant B2C Commerce sells; one Salesforce has never had comes back with an empty productId.
  const pod = { success: true, errors: [], productId: '', stockKeepingUnit: '6010023', name: 'Eco Pod, Green Tea', productClass: null, unitPrice: 11.5, listPrice: 11.5,
    attributes: [{ apiName: 'count', label: 'Count', variationAttributeValues: values('6', '12', '24') }],
    variants: [{ productId: '', stockKeepingUnit: '6010023-6', unitPrice: 11.5, variationValues: { count: '6' } }, { productId: V12, stockKeepingUnit: '6010023-12', unitPrice: 21.5, variationValues: { count: '12' } },
      { productId: '', stockKeepingUnit: '6010023-24', unitPrice: 40.5, variationValues: { count: '24' } }] };
  // A master Salesforce has a product for, with none of its variants: the master itself can't be ordered either.
  const polo = (sku) => ({ success: true, errors: [], productId: sku === 'POLO' ? M : '', stockKeepingUnit: sku, name: 'Men&#39;s Horizon Polo', productClass: null, unitPrice: 45,
    attributes: [{ apiName: 'size', label: 'Size', variationAttributeValues: values('M', 'L') }],
    variants: [{ productId: '', stockKeepingUnit: 'POLO-M', unitPrice: 45, variationValues: { size: 'M' } }, { productId: '', stockKeepingUnit: 'POLO-L', unitPrice: 45, variationValues: { size: 'L' } }] });
  const o = fakeOrg({ gets: [
    [new RegExp(`^${OM}\\?`), { success: true, errors: [], products: [{ name: 'Eco Pod, Green Tea', productClass: 'Simple', stockKeepingUnit: '6010023' },
      { name: 'Men&#39;s Horizon Polo', productClass: 'Simple', stockKeepingUnit: 'POLO' }, { name: 'Men&#39;s Horizon Polo', productClass: 'Simple', stockKeepingUnit: 'POLO-M' }] }],
    [new RegExp(`^${OM}/6010023\\?`), pod], [new RegExp(`^${OM}/(POLO(?:-M)?)\\?`), (p) => polo(p.match(/products\/([^?]+)/)[1])]] });
  const r = await o.core.route(`/api/cs/products?q=pod&store=${WS}&account=${ACC}`);
  assert.equal(r.list.length, 2, 'the polo found through its master and through a variant is one product');
  const [x, y] = r.list;
  assert.deepEqual([x.productId, x.sku, x.price, x.parentName], [V12, '6010023-12', 21.5, 'Eco Pod, Green Tea'], 'the variant Salesforce has, not the first option');
  assert.deepEqual(x.variants.map((v) => v.productId), [null, V12, null]);
  assert.deepEqual([y.productId, y.name, y.parentName], [null, "Men's Horizon Polo", "Men's Horizon Polo"], 'no variant to order, and not the master either');
});

test('a Lightning store’s CMS images load from its Experience Cloud site, looked up once per store', async () => {
  const WS = id18('0ZE', 1), ACC = id18('001', 9), NET = id18('0DB', 1), P1 = id18('01t', 1);
  const OM = `/commerce/order-management/webstores/${WS}/products`, MEDIA = '/cms/delivery/media/MCK?recordId=01tB0000001e8C1&amp;language=en_US&amp;buyerId=000000000000000';
  const o = fakeOrg({ queries: [[new RegExp(`FROM WebStoreNetwork WHERE WebStoreId = '${WS}'`), [{ NetworkId: NET }]]], gets: [
    [new RegExp(`^/connect/communities/${NET}$`), { id: NET, siteUrl: 'https://shop.my.site.com/Alpine', status: 'Live' }],
    [new RegExp(`^${OM}\\?`), { success: true, errors: [], products: [{ name: 'Kwurreeg Pod Coffee', productClass: 'Simple', stockKeepingUnit: 'K1', image: { url: MEDIA } }] }],
    [new RegExp(`^${OM}/(K1|${P1})\\?`), { success: true, errors: [], productId: P1, stockKeepingUnit: 'K1', name: 'Kwurreeg Pod Coffee', productClass: 'Simple', unitPrice: 59.99,
      imageGroups: [{ images: [{ url: MEDIA, alternateText: 'Coffee' }] }], attributes: [], variants: [] }]] });
  const site = 'https://shop.my.site.com/Alpine/sfsites/c/cms/delivery/media/MCK?recordId=01tB0000001e8C1&language=en_US&buyerId=000000000000000';
  assert.equal((await o.core.route(`/api/cs/products?q=coffee&store=${WS}&account=${ACC}`)).list[0].image, site);
  await o.core.route(`/api/cs/products?q=pods&store=${WS}&account=${ACC}`);
  assert.equal((await o.core.route(`/api/cs/product/${P1}?store=${WS}&account=${ACC}`)).image, site);
  assert.equal(o.calls.filter((c) => c.startsWith('/connect/')).length, 1, 'the site is looked up once per store');
  // A site address that isn't https is ignored, as is a store with no site.
  const plain = fakeOrg({ queries: [[/FROM WebStoreNetwork/, [{ NetworkId: NET }]]], gets: [[/^\/connect\/communities\//, { siteUrl: 'http://shop.example/Alpine' }],
    [new RegExp(`^${OM}\\?`), { success: true, errors: [], products: [{ name: 'Kwurreeg Pod Coffee', productClass: 'Simple', stockKeepingUnit: 'K1', image: { url: MEDIA } }] }],
    [new RegExp(`^${OM}/K1\\?`), { success: true, errors: [], productId: P1, stockKeepingUnit: 'K1', name: 'Kwurreeg Pod Coffee', unitPrice: 59.99, attributes: [], variants: [] }]] });
  assert.equal((await plain.core.route(`/api/cs/products?q=coffee&store=${WS}&account=${ACC}`)).list[0].image, null);
});

test('a variation family starts at its first option, whichever variant the search hit, unless its SKU was typed', async () => {
  const WS = id18('0ZE', 1), ACC = id18('001', 9), V6 = id18('01t', 6), V12 = id18('01t', 12), V24 = id18('01t', 24);
  const OM = `/commerce/order-management/webstores/${WS}/products`;
  const pack = (v) => ({ 'Pack Size': v });
  // Order Management lists the variants in its own order; the options carry the order the store shows them in.
  const details = { success: true, errors: [], productId: V24, stockKeepingUnit: '6010000-24', name: 'Chai Post - 60 pack', productClass: 'Variation', unitPrice: 96,
    attributes: [{ apiName: '00N1', label: 'Pack Size', variationAttributeValues: [{ name: '6 pack', value: '6 pack', orderable: true }, { name: '12 pack', value: '12 pack', orderable: true }, { name: '60 pack', value: '60 pack', orderable: true }] }],
    variants: [{ productId: V24, stockKeepingUnit: '6010000-24', unitPrice: 96, variationValues: pack('60 pack') }, { productId: V12, stockKeepingUnit: '6010000-12', unitPrice: 22, variationValues: pack('12 pack') },
      { productId: V6, stockKeepingUnit: '6010000-6', unitPrice: 12, variationValues: pack('6 pack') }] };
  const o = fakeOrg({ gets: [
    [new RegExp(`^${OM}\\?`), { success: true, errors: [], products: [{ name: 'Chai Post - 60 pack', productClass: 'Variation', stockKeepingUnit: '6010000-24' }] }],
    [new RegExp(`^${OM}/6010000-24\\?`), details]] });
  const byName = await o.core.route(`/api/cs/products?q=chai&store=${WS}&account=${ACC}`);
  assert.deepEqual(byName.list.map((x) => [x.productId, x.sku, x.price, x.parentName]), [[V6, '6010000-6', 12, 'Chai Post']]);
  const bySku = await o.core.route(`/api/cs/products?q=6010000-24&store=${WS}&account=${ACC}`);
  assert.deepEqual(bySku.list.map((x) => [x.productId, x.sku, x.price, x.parentName]), [[V24, '6010000-24', 96, 'Chai Post']]);
});

test('each Lightning store says whether its site is live; a B2C Commerce store has no site in the org', async () => {
  const LIVE = id18('0ZE', 1), DOWN = id18('0ZE', 2), NONE = id18('0ZE', 3), B2CE = id18('0ZE', 4), ACC = id18('001', 9);
  const schema = { WebStore: [...f('Id', 'Name', 'Type')], WebStoreNetwork: [...f('Id', 'WebStoreId'), ref('NetworkId', 'Network', 'Network')], Network: [...f('Id', 'Status')] };
  const o = fakeOrg({ schema, objects: [...Object.keys(SCHEMA), ...Object.keys(schema)], queries: [
    [/FROM WebStore ORDER BY Name/, [{ Id: LIVE, Name: 'Alpine', Type: 'B2C' }, { Id: DOWN, Name: 'a', Type: 'B2C' }, { Id: NONE, Name: 'No site', Type: 'B2B' }, { Id: B2CE, Name: 'Correct Alpine WebStore', Type: 'B2CE' }]],
    [/FROM WebStoreNetwork/, [{ WebStoreId: LIVE, Network: { Status: 'Live' } }, { WebStoreId: DOWN, Network: { Status: 'DownForMaintenance' } }]],
    [/FROM WebStorePricebook/, []], [/FROM StoreIntegratedService/, []], [/FROM BuyerAccount/, []], [/FROM BuyerGroupMember/, []], [/FROM User WHERE AccountId/, []], [/FROM OrderSummary WHERE AccountId/, []]] });
  const r = await o.core.route(`/api/cs/stores?account=${ACC}`);
  assert.deepEqual(r.stores.map((s) => [s.name, s.site, s.live]), [['Alpine', 'Live', true], ['a', 'DownForMaintenance', false], ['No site', null, false], ['Correct Alpine WebStore', null, null]]);
  // An org whose sites can't be read says nothing either way.
  const blind = fakeOrg({ schema: { WebStore: schema.WebStore }, objects: [...Object.keys(SCHEMA), 'WebStore'], queries: [[/FROM WebStore ORDER BY Name/, [{ Id: LIVE, Name: 'Alpine', Type: 'B2C' }]], [/FROM WebStorePricebook/, []], [/FROM StoreIntegratedService/, []],
    [/FROM BuyerAccount/, []], [/FROM BuyerGroupMember/, []], [/FROM User WHERE AccountId/, []], [/FROM OrderSummary WHERE AccountId/, []]] });
  assert.deepEqual((await blind.core.route(`/api/cs/stores?account=${ACC}`)).stores.map((s) => s.live), [null]);
});

test('each B2C Commerce store says whether it took an order in the last 12 months, one indexed lookup each', async () => {
  const BUSY = id18('0ZE', 1), IDLE = id18('0ZE', 2), LIGHT = id18('0ZE', 3), ACC = id18('001', 9);
  const schema = { WebStore: [...f('Id', 'Name', 'Type')], OrderSummary: [...ORG.OrderSummary, ref('SalesStoreId', 'SalesStore', 'WebStore')] };
  const o = fakeOrg({ schema, objects: [...Object.keys(SCHEMA), ...Object.keys(schema)], queries: [
    [/FROM WebStore ORDER BY Name/, [{ Id: BUSY, Name: 'Correct Alpine WebStore', Type: 'B2CE' }, { Id: IDLE, Name: 'RefArch USD', Type: 'B2CE' }, { Id: LIGHT, Name: 'Alpine', Type: 'B2C' }]],
    [/FROM OrderSummary WHERE SalesStoreId = /, (q) => (q.includes(BUSY) ? [{ Id: id18('1Os', 1) }] : [])],
    [/FROM WebStorePricebook/, []], [/FROM StoreIntegratedService/, []], [/FROM BuyerAccount/, []], [/FROM BuyerGroupMember/, []], [/FROM User WHERE AccountId/, []], [/FROM OrderSummary WHERE AccountId/, []]] });
  const r = await o.core.route(`/api/cs/stores?account=${ACC}`);
  assert.deepEqual(r.stores.map((s) => [s.name, s.ordered]), [['Correct Alpine WebStore', true], ['RefArch USD', false], ['Alpine', null]]);
  const asked = o.soql().filter((q) => /FROM OrderSummary WHERE SalesStoreId/.test(q));
  assert.equal(asked.length, 2, 'Lightning stores aren’t asked: their site says whether they sell');
  assert.ok(asked.every((q) => /OrderedDate = LAST_N_DAYS:365 LIMIT 1$/.test(q)), asked.join('\n'));
});

test('B2CE stores (B2C Commerce sites) are offered for a new order, with no price book of their own', async () => {
  const B2C = id18('0ZE', 1), B2CE = id18('0ZE', 2), ACC = id18('001', 9);
  const schema = { WebStore: [...f('Id', 'Name', 'Type', 'SupportedCurrencies', 'DefaultLanguage')] };
  const o = fakeOrg({ schema, objects: [...Object.keys(SCHEMA), ...Object.keys(schema)], queries: [
    [/FROM WebStore ORDER BY Name/, [{ Id: B2C, Name: 'Alpine', Type: 'B2C' }, { Id: B2CE, Name: 'Correct Alpine WebStore', Type: 'B2CE' }]],
    [/FROM WebStorePricebook/, [{ WebStoreId: B2C, Pricebook2Id: id18('01s', 1) }]], [/FROM StoreIntegratedService/, [{ StoreId: B2CE, ServiceProviderType: 'Payment' }]],
    [/FROM BuyerAccount/, []], [/FROM BuyerGroupMember/, []], [/FROM User WHERE AccountId/, []], [/FROM OrderSummary WHERE AccountId/, [{ SalesStoreId: B2CE }]]] });
  const r = await o.core.route(`/api/cs/stores?account=${ACC}`);
  assert.deepEqual(r.stores.map((s) => [s.name, s.type, s.pricebooks.length, s.payment]), [['Alpine', 'B2C', 1, false], ['Correct Alpine WebStore', 'B2CE', 0, true]]);
  assert.equal(r.recent, B2CE);
  assert.doesNotMatch(o.soql().find((q) => /FROM WebStore ORDER/.test(q)), /B2CE/);
});

test('a variation parent in the results is priced through its first variant', async () => {
  const WS = id18('0ZE', 1), ACC = id18('001', 9), PARENT = id18('01t', 1), V6 = id18('01t', 6);
  const OM = `/commerce/order-management/webstores/${WS}/products`, asked = [];
  const variants = [{ productId: V6, stockKeepingUnit: 'P-6', unitPrice: 12, variationValues: { Size: 'S' } }];
  const o = fakeOrg({ gets: [
    [new RegExp(`^${OM}\\?`), { success: true, errors: [], products: [{ name: 'Parent', productClass: 'VariationParent', stockKeepingUnit: 'P' }] }],
    [new RegExp(`^${OM}/P\\?`), (p) => { asked.push(p); return { success: true, errors: [], productId: PARENT, productClass: 'VariationParent', variants: [{ ...variants[0], unitPrice: 0 }] }; }],
    [new RegExp(`^${OM}/P-6\\?`), (p) => { asked.push(p); return { success: true, errors: [], productId: V6, stockKeepingUnit: 'P-6', name: 'Parent S', productClass: 'Variation', unitPrice: 12, variants }; }]] });
  const r = await o.core.route(`/api/cs/products?q=parent&store=${WS}&account=${ACC}`);
  assert.match(asked[0], /\/P\?.*&excludePrices=true$/);
  assert.deepEqual(r.list.map((x) => [x.productId, x.sku, x.price, x.parentName]), [[V6, 'P-6', 12, 'Parent']]);
});

test('when Order Management’s product search fails, the store’s catalog is searched for what the customer is entitled to, and it says so', async () => {
  const WS = id18('0ZE', 1), ACC = id18('001', 9), P1 = id18('01t', 1), PB = id18('01s', 1);
  const schema = { WebStoreCatalog: [...f('Id', 'ProductCatalogId', 'SalesStoreId')], BuyerGroupMember: [...f('Id', 'BuyerGroupId', 'BuyerId')],
    PricebookEntry: [...f('Id', 'UnitPrice', 'IsActive', 'CurrencyIsoCode'), ref('Pricebook2Id', 'Pricebook2', 'Pricebook2'), ref('Product2Id', 'Product2', 'Product2')] };
  const o = fakeOrg({ schema, objects: [...Object.keys(schema), 'Account'], gets: [[/^\/commerce\/order-management\/webstores\/\w+\/products\?/, () => { throw new Error('Something went wrong while contacting the search provider (404 NOT_FOUND). Contact your store admin with this reference code: x.'); }]],
    queries: [[/FROM WebStorePricebook/, [{ Pricebook2Id: PB }]], [/FROM ProductCategory WHERE CatalogId IN/, [{ Id: id18('0ZG', 1) }]], [/FROM CommerceEntitlementBuyerGroup/, [{ PolicyId: id18('1Ce', 1) }]],
      [/FROM PricebookEntry WHERE/, [{ Id: id18('01u', 1), UnitPrice: 11.5, Product2Id: P1, Product2: { Name: 'Eco Pod, Chai', StockKeepingUnit: '6010018' } }]]] });
  const r = await o.core.route(`/api/cs/products?q=chai&store=${WS}&account=${ACC}`);
  assert.deepEqual([r.source, r.list[0].productId], ['catalog', P1]);
  assert.match(r.note, /^Order Management’s product search isn’t working \(Something went wrong while contacting the search provider \(404 NOT_FOUND\)\), so this searches the store’s catalog directly\.$/);
  const q = o.soql().find((x) => /FROM PricebookEntry WHERE/.test(x));
  assert.match(q, /Product2Id IN \(SELECT ProductId FROM ProductCategoryProduct WHERE ProductCategoryId IN/);
  assert.match(q, /Product2Id IN \(SELECT ProductId FROM CommerceEntitlementProduct WHERE PolicyId IN/);
});

test('one product as Order Management shows it to the customer: details, price, how many they may buy and its options', async () => {
  const WS = id18('0ZE', 1), ACC = id18('001', 9), V6 = id18('01t', 6), V12 = id18('01t', 12);
  const o = fakeOrg({ gets: [
    [new RegExp(`^/commerce/order-management/webstores/${WS}/products/${V6}\\?effectiveAccountId=${ACC}$`), { success: true, errors: [], productId: V6, stockKeepingUnit: '6010000-6', name: 'Chai Post - 6 pack',
      productClass: 'Variation', description: '<p>Six bottles of <b>chai</b> &amp; more.</p>', unitPrice: 12, listPrice: 14, currencyIsoCode: 'USD', productQuantityRule: { minimum: '1', maximum: '10', increment: '1' },
      imageGroups: [{ images: [{ url: '/cms/delivery/media/MC1', alternateText: 'x' }, { url: 'https://img.example/6.jpg', alternateText: 'Six pack' }] }],
      attributes: [{ apiName: '00N1', label: 'Pack Size', variationAttributeValues: [{ name: '6 pack', value: '6 pack', orderable: true }, { name: '12 pack', value: '12 pack', orderable: true }] }],
      variants: [{ productId: V6, stockKeepingUnit: '6010000-6', unitPrice: 12, variationValues: { 'Pack Size': '6 pack' } }, { productId: V12, stockKeepingUnit: '6010000-12', unitPrice: 22, variationValues: { 'Pack Size': '12 pack' } }] }]] });
  const r = await o.core.route(`/api/cs/product/${V6}?store=${WS}&account=${ACC}`);
  assert.deepEqual(r, { id: V6, name: 'Chai Post - 6 pack', sku: '6010000-6', kind: 'Variation', parentName: 'Chai Post', description: 'Six bottles of chai & more.', image: 'https://img.example/6.jpg', imageAlt: 'Six pack',
    rule: { min: 1, max: 10, step: 1 }, price: { unit: 12, list: 14, currency: 'USD' },
    options: [{ name: 'Pack Size', values: [{ value: '6 pack', label: '6 pack', orderable: true }, { value: '12 pack', label: '12 pack', orderable: true }] }],
    variants: [{ productId: V6, sku: '6010000-6', price: 12, listPrice: null, values: { 'Pack Size': '6 pack' } }, { productId: V12, sku: '6010000-12', price: 22, listPrice: null, values: { 'Pack Size': '12 pack' } }] });
  await assert.rejects(o.core.route(`/api/cs/product/${V6}?store=${WS}&account=nope`), /Bad Id/);
});

test('stock for a new order: the store’s inventory source, else its delivery setup’s location group, else the agent’s pick', async () => {
  const WS = id18('0ZE', 1), G1 = id18('0gh', 1), G2 = id18('0gh', 2);
  const schema = { LocationGroup: [...f('Id', 'LocationGroupName', 'ExternalReference', 'ShouldSyncWithOci')],
    WebStoreInventorySource: [...f('Id', 'LocationSourceExtRef', 'IsEnabled', 'IsDefault', 'InventoryDimension'), ref('WebStoreId', 'WebStore', 'WebStore'), ref('LocationSourceId', 'LocationSource', 'Location', 'LocationGroup')],
    DeliveryEstimationSetup: [...f('Id', 'Name', 'IsEnabled'), ref('LocationGroupId', 'LocationGroup', 'LocationGroup'), ref('ChannelId', 'Channel', 'SalesChannel', 'WebStore')], WebStore: [...f('Id', 'Name')] };
  const base = [[/FROM LocationGroup WHERE ExternalReference != null/, [{ Id: G1, LocationGroupName: 'Alpine Storefront', ExternalReference: 'nto-web' }, { Id: G2, LocationGroupName: 'Alpine Wholesale', ExternalReference: 'AlpineB2B' }]],
    [/FROM DeliveryEstimationSetup/, [{ Name: 'Alpine', IsEnabled: true, LocationGroupId: G1 }]], [/FROM WebStore WHERE Id/, [{ Name: 'Alpine' }]]];
  const oci = (b) => ({ locationGroups: [{ locationGroupIdentifier: b.locationGroupIdentifiers[0], inventoryRecords: [
    { stockKeepingUnit: 'A', exists: true, availableToFulfill: 10, availableToOrder: 110, onHand: 10, reserved: 0, futures: [{ expectedDate: '2099-01-02T00:00:00.000Z', quantity: 100 }, { expectedDate: '2000-01-01T00:00:00.000Z', quantity: 5 }] },
    { stockKeepingUnit: 'B', exists: false }] }], asked: b });
  // No inventory source: the delivery setup's group, and available to order.
  let o = fakeOrg({ schema, objects: Object.keys(schema), queries: [[/FROM WebStoreInventorySource/, []], ...base], posts: [[/get-availability$/, oci]] });
  let r = await o.core.route(`/api/cs/availability?store=${WS}&skus=A,B`);
  assert.deepEqual([r.at.name, r.at.from, r.dimension], ['Alpine Storefront', 'setup', 'availableToOrder']);
  assert.deepEqual(r.bySku.A, { known: true, qty: 110, atf: 10, ato: 110, onHand: 10, reserved: 0, next: { date: '2099-01-02T00:00:00.000Z', qty: 100 } });
  assert.deepEqual(r.bySku.B, { known: false });
  assert.deepEqual(o.bodies[0], { locationGroupIdentifiers: ['nto-web'], stockKeepingUnits: ['A', 'B'] });
  // The store's own inventory source wins, with its dimension; the agent's pick wins over both.
  o = fakeOrg({ schema, objects: Object.keys(schema), queries: [[/FROM WebStoreInventorySource/, [{ LocationSourceExtRef: 'AlpineB2B', LocationSourceId: G2, InventoryDimension: 'AvailableToFulfill', IsEnabled: true }]], ...base], posts: [[/get-availability$/, oci]] });
  r = await o.core.route(`/api/cs/availability?store=${WS}&skus=A`);
  assert.deepEqual([r.at.name, r.at.from, r.bySku.A.qty], ['Alpine Wholesale', 'store', 10]);
  r = await o.core.route(`/api/cs/availability?store=${WS}&skus=A&group=${G1}`);
  assert.deepEqual([r.at.name, r.at.from], ['Alpine Storefront', 'chosen']);
  await assert.rejects(o.core.route(`/api/cs/availability?store=${WS}&skus=a'b`), /Bad input/);
  // One location (where a fulfillment order would come from). OCI answers with both lists, the groups' one empty.
  const L1 = id18('131', 1), lschema = { ...schema, Location: [...f('Id', 'Name', 'ExternalReference')] };
  o = fakeOrg({ schema: lschema, objects: Object.keys(lschema), queries: [[/FROM Location WHERE Id/, [{ Id: L1, Name: 'Mission District', ExternalReference: '0160' }]], [/FROM WebStoreInventorySource/, []], ...base],
    posts: [[/get-availability$/, (b) => ({ locationGroups: [], locations: [{ locationIdentifier: b.locationIdentifiers[0], inventoryRecords: [{ stockKeepingUnit: 'A', exists: true, availableToFulfill: 7, availableToOrder: 7, onHand: 9, reserved: 2, futures: [] }] }] })]] });
  r = await o.core.route(`/api/cs/availability?store=${WS}&skus=A&location=${L1}`);
  assert.deepEqual([r.at.kind, r.at.ref, r.bySku.A.known, r.bySku.A.qty], ['location', '0160', true, 7]);
  assert.deepEqual(o.bodies.at(-1), { locationIdentifiers: ['0160'], stockKeepingUnits: ['A'] });
  // Every location at once (Fulfil, Move, Reship): one call, each location's stock to fulfill, and the one OCI doesn't know.
  const L2 = id18('131', 2), L3 = id18('131', 3);
  o = fakeOrg({ schema: lschema, objects: Object.keys(lschema), queries: [[/FROM Location WHERE Id IN/, [{ Id: L1, Name: 'Mission District', ExternalReference: '0160' }, { Id: L2, Name: 'Reno', ExternalReference: 'reno' }, { Id: L3, Name: 'Back room', ExternalReference: null }]]],
    posts: [[/get-availability$/, () => ({ locationGroups: [], locations: [
      { locationIdentifier: 'reno', inventoryRecords: [{ stockKeepingUnit: 'A', exists: true, availableToFulfill: 500, availableToOrder: 520, onHand: 500, reserved: 0, futures: [] }] },
      { locationIdentifier: '0160', inventoryRecords: [{ stockKeepingUnit: 'A', exists: true, availableToFulfill: 7, availableToOrder: 9, onHand: 9, reserved: 2, futures: [] }, { stockKeepingUnit: 'B', exists: false }] }] })]] });
  r = await o.core.route(`/api/cs/availability?store=${WS}&skus=A,B&locations=${L1},${L2},${L3}`);
  assert.equal(o.bodies.length, 1);
  assert.deepEqual(o.bodies[0], { locationIdentifiers: ['0160', 'reno'], stockKeepingUnits: ['A', 'B'] });
  assert.deepEqual([r.dimension, r.unknown], ['availableToFulfill', [L3]]);
  assert.deepEqual([r.byLocation[L1].A.qty, r.byLocation[L1].B.known, r.byLocation[L2].A.qty, r.byLocation[L2].B.known], [7, false, 500, false]);
  await assert.rejects(o.core.route(`/api/cs/availability?store=${WS}&skus=A&locations=${L1},nope`), /Bad input/);
  // OCI fails the whole call for one location it hasn't synced: that one is dropped and the rest asked again. A shared
  // reference is sent once.
  const L4 = id18('131', 4), L5 = id18('131', 5);
  o = fakeOrg({ schema: lschema, objects: Object.keys(lschema), queries: [[/FROM Location WHERE Id IN/, [{ Id: L1, Name: 'Mission District', ExternalReference: '0160' }, { Id: L4, Name: 'Test DD', ExternalReference: '02324' }, { Id: L5, Name: 'Times Square', ExternalReference: '0160' }]]],
    posts: [[/get-availability$/, (b) => { if (b.locationIdentifiers.includes('02324')) throw new Error("No location exists with ID '02324'");
      return { locationGroups: [], locations: [{ locationIdentifier: '0160', inventoryRecords: [{ stockKeepingUnit: 'A', exists: true, availableToFulfill: 7, futures: [] }] }] }; }]] });
  r = await o.core.route(`/api/cs/availability?store=${WS}&skus=A&locations=${L1},${L4},${L5}`);
  assert.deepEqual(o.bodies.map((b) => b.locationIdentifiers), [['0160', '02324'], ['0160']]);
  assert.deepEqual([r.unknown, r.byLocation[L1].A.qty, r.byLocation[L5].A.qty], [[L4], 7, 7]);
});
