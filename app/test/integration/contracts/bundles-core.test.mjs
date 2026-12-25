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
// Bundles read with an order (om-core.js): csOrder's bundles and what each action can take of them, the facts the write gate
// checks a request against, a bundle product's parts, and an org without the fields, which reads as it always has.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeOrg } from "../../support/fake-org.mjs";

const ref = (name, relationshipName, ...referenceTo) => ({ name, relationshipName, referenceTo });
const f = (...names) => names.map((name) => ({ name }));
const id18 = (p, n) => p + String(n).padStart(18 - p.length, '0');
const OS = id18('1Os', 1), WS = id18('0ZE', 1), DG = id18('0ag', 1), K = id18('10u', 1), T = id18('10u', 2), S = id18('10u', 3), F = id18('10u', 4), X = id18('10u', 5);
const FO = id18('0a3', 1), RO = id18('0RO', 1), P = id18('01t', 9);
const OIS = [...f('Id', 'Name', 'TypeCode', 'Status', 'Quantity', 'QuantityOrdered', 'QuantityAvailableToCancel', 'QuantityAvailableToReturn', 'QuantityAvailableToFulfill', 'QuantityAvailableToReship',
  'UnitPrice', 'TotalLineAmount', 'AdjustedLineAmount'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary'), ref('OrderDeliveryGroupSummaryId', 'OrderDeliveryGroupSummary', 'OrderDeliveryGroupSummary')];
const SCHEMA = {
  OrderSummary: [...f('Id', 'OrderNumber', 'Status', 'OrderLifeCycleType', 'CurrencyIsoCode', 'OrderedDate', 'GrandTotalAmount'), ref('AccountId', 'Account', 'Account'), ref('SalesStoreId', 'SalesStore', 'WebStore')],
  OrderItemSummary: [...OIS, ref('MainOrderItemSummaryId', 'MainOrderItemSummary', 'OrderItemSummary')],
  OrderItemSummaryRelationship: [f('Id')[0], ...f('MainOrderItemSummaryRole', 'AssociatedOrderItemSummaryRole', 'AssociatedOrderItemSumPricing', 'AssociatedQuanScaleMethod'),
    ref('MainOrderItemSummaryId', 'MainOrderItemSummary', 'OrderItemSummary'), ref('AssociatedOrderItemSummaryId', 'AssociatedOrderItemSummary', 'OrderItemSummary'), ref('MainOrderSummaryId', 'MainOrderSummary', 'OrderSummary')],
  OrderDeliveryGroupSummary: [...f('Id', 'DeliverToName'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary')],
  WebStore: [...f('Id', 'Name', 'Type')],
  FulfillmentOrder: [...f('Id', 'FulfillmentOrderNumber', 'Status', 'StatusCategory', 'CreatedDate'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary')],
  FulfillmentOrderLineItem: [...f('Id', 'Quantity', 'OriginalQuantity', 'TypeCode'), ref('FulfillmentOrderId', 'FulfillmentOrder', 'FulfillmentOrder'), ref('OrderItemSummaryId', 'OrderItemSummary', 'OrderItemSummary')],
  ReturnOrder: [...f('Id', 'ReturnOrderNumber', 'Status', 'CreatedDate'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary')],
  ReturnOrderLineItem: [...f('Id', 'QuantityExpected', 'QuantityReceived', 'Type', 'TypeCode'), ref('ReturnOrderId', 'ReturnOrder', 'ReturnOrder'), ref('OrderItemSummaryId', 'OrderItemSummary', 'OrderItemSummary'), ref('ChangeOrderItemId', 'ChangeOrderItem', 'OrderItem')],
  ProductRelatedComponent: [...f('Id', 'Quantity', 'DoesBundlePriceIncludeChild', 'QuantityScaleMethod', 'ParentProductRole', 'ChildProductRole', 'IsDefaultComponent', 'Sequence'),
    ref('ParentProductId', 'ParentProduct', 'Product2'), ref('ChildProductId', 'ChildProduct', 'Product2'), ref('ProductRelationshipTypeId', 'ProductRelationshipType', 'ProductRelationshipType')],
  Product2: [...f('Id', 'Name', 'StockKeepingUnit')],
};
const objects = Object.keys(SCHEMA);
const row = (Id, Name, q, extra = {}) => ({ Id, Name, TypeCode: 'Product', Status: 'ORDERED', Quantity: q, QuantityOrdered: q, QuantityAvailableToCancel: q, QuantityAvailableToReturn: 0, QuantityAvailableToFulfill: q,
  QuantityAvailableToReship: 0, UnitPrice: 0, TotalLineAmount: 0, AdjustedLineAmount: 0, OrderDeliveryGroupSummaryId: DG, OrderSummaryId: OS, ...extra });
// Two Summit camp kits ($249 each, a tent, a stove and two fuel canisters per kit) and a tee on its own.
const LINES = [row(K, 'Summit camp kit', 2, { UnitPrice: 249, TotalLineAmount: 498, AdjustedLineAmount: 498 }), row(T, 'Trailhead 2 tent', 2, { MainOrderItemSummaryId: K }),
  row(S, 'Ember stove', 2, { MainOrderItemSummaryId: K }), row(F, 'Fuel canister', 4, { MainOrderItemSummaryId: K }), row(X, 'Merino tee', 1, { UnitPrice: 48, TotalLineAmount: 48, AdjustedLineAmount: 48 })];
const rel = (part) => ({ Id: id18('0Wr', part.slice(-2)), MainOrderItemSummaryId: K, AssociatedOrderItemSummaryId: part, MainOrderItemSummaryRole: 'Bundle', AssociatedOrderItemSummaryRole: 'BundleComponent',
  AssociatedOrderItemSumPricing: 'IncludedInBundlePrice', AssociatedQuanScaleMethod: 'Proportional', MainOrderSummaryId: OS });
const RELS = [rel(T), rel(S), rel(F)];
const queries = (over = {}) => [
  [/FROM OrderSummary WHERE Id/, [{ Id: OS, OrderNumber: '00035800', Status: 'Approved', OrderLifeCycleType: 'MANAGED', CurrencyIsoCode: 'USD', SalesStoreId: WS, GrandTotalAmount: 600 }]],
  [/FROM OrderItemSummaryRelationship/, over.rels ?? RELS],
  [/FROM OrderItemSummary WHERE OrderSummaryId/, over.lines ?? LINES],
  [/FROM OrderDeliveryGroupSummary/, [{ Id: DG, DeliverToName: 'Avery Chen' }]],
  [/FROM OrderDeliveryMethod/, []],
  [/FROM WebStore WHERE Id/, [{ Id: WS, Name: 'Northwind', Type: over.storeType ?? 'B2C' }]],
  [/FROM FulfillmentOrderLineItem/, over.folis ?? [{ Id: id18('0a4', 1), FulfillmentOrderId: FO, OrderItemSummaryId: K, Quantity: 2, TypeCode: 'Product' }, ...[[T, 2], [S, 2], [F, 4]].map(([id, q], i) => ({ Id: id18('0a4', i + 2), FulfillmentOrderId: FO, OrderItemSummaryId: id, Quantity: q, TypeCode: 'Product' }))]],
  [/FROM FulfillmentOrder WHERE/, over.fos ?? [{ Id: FO, FulfillmentOrderNumber: 'FO-1', Status: 'Allocated', StatusCategory: 'ACTIVATED', OrderSummaryId: OS }]],
  [/FROM ReturnOrderLineItem/, over.rolis ?? []],
  [/FROM ReturnOrder WHERE/, over.ros ?? []],
];

test('csOrder groups a kit and counts it as one item', async () => {
  const { core } = fakeOrg({ objects, schema: SCHEMA, queries: queries() });
  const r = await core.route(`/api/cs/order/${OS}`);
  assert.deepEqual(r.bundles.map((b) => [b.id, b.lines, b.cancelable]), [[K, [K, T, S, F], 2]]);
  assert.deepEqual(r.lines.map((l) => [l.id, l.bundleId ?? null, l.partOf]), [[K, K, null], [T, K, K], [S, K, K], [F, K, K], [X, null, null]]);
  assert.equal(r.can.cancel, true);
  assert.equal(r.addBundle, true);
  assert.deepEqual(r.fulfillment[0].bundles, [{ bundleId: K, lines: [id18('0a4', 1), id18('0a4', 2), id18('0a4', 3), id18('0a4', 4)], units: 2, split: false, why: null }]);
});

test('a kit whose parts are half shipped can’t be cancelled, and the order says so', async () => {
  const lines = LINES.map((l) => (l.Id === T ? { ...l, QuantityAvailableToCancel: 0 } : l));
  const { core } = fakeOrg({ objects, schema: SCHEMA, queries: queries({ lines: lines.filter((l) => l.Id !== X) }) });
  const r = await core.route(`/api/cs/order/${OS}`);
  assert.equal(r.bundles[0].cancelable, 0);
  assert.equal(r.bundles[0].why.cancelable, 'Its Trailhead 2 tent has shipped and its Ember stove hasn’t.');
  assert.equal(r.can.cancel, false, 'the stove alone can’t be cancelled');
});

test('relationships unreadable: falls back', async () => {
  const { core } = fakeOrg({ objects: objects.filter((o) => o !== 'OrderItemSummaryRelationship'), schema: SCHEMA, queries: queries() });
  const r = await core.route(`/api/cs/order/${OS}`);
  assert.deepEqual(r.bundles[0].parts.map((p) => [p.scale, p.included, p.per]), [['Proportional', true, 1], ['Proportional', true, 1], ['Proportional', true, 2]]);
  const failing = fakeOrg({ objects, schema: SCHEMA, queries: queries({ rels: () => { throw new Error('INSUFFICIENT_ACCESS'); } }) });
  assert.equal((await failing.core.route(`/api/cs/order/${OS}`)).bundles[0].lines.length, 4);
});

test('no bundle fields: nothing changes', async () => {
  const schema = { ...SCHEMA, OrderItemSummary: OIS };
  const plain = LINES.map(({ MainOrderItemSummaryId, ...l }) => l);
  const org = fakeOrg({ objects, schema, queries: queries({ lines: plain }) });
  const r = await org.core.route(`/api/cs/order/${OS}`);
  assert.deepEqual(r.bundles, []);
  assert.ok(r.lines.every((l) => !('bundleId' in l) && !('partOf' in l)));
  assert.ok(!('bundles' in r.fulfillment[0]));
  assert.ok(!org.soql().some((q) => /OrderItemSummaryRelationship/.test(q)), 'no relationship read');
});

test('a B2C Commerce order with a kit can’t be repriced, and Edit can’t add a bundle there', async () => {
  const { core } = fakeOrg({ objects, schema: SCHEMA, queries: queries({ storeType: 'B2CE' }) });
  const r = await core.route(`/api/cs/order/${OS}`);
  assert.deepEqual([r.can.reprice, r.addBundle], [false, false]);
});

test('bundleFacts reads lines, links, fulfillment and return lines', async () => {
  const rolis = [{ Id: id18('0RL', 1), ReturnOrderId: RO, OrderItemSummaryId: K, QuantityExpected: 2 }];
  const org = fakeOrg({ objects, schema: SCHEMA, queries: queries({ rolis }) });
  const fx = await org.core.bundleFacts(OS);
  assert.deepEqual(fx.bundles.map((b) => b.lines), [[K, T, S, F]]);
  assert.deepEqual(fx.lines[K], { qty: 2, amount: 498 });
  assert.equal(fx.foLines[id18('0a4', 4)], F);
  assert.deepEqual(fx.returnLines, { [id18('0RL', 1)]: K });
  assert.deepEqual(fx.returnExpected, { [id18('0RL', 1)]: 2 });
  const plain = LINES.map(({ MainOrderItemSummaryId, ...l }) => l);
  const lean = fakeOrg({ objects, schema: SCHEMA, queries: queries({ lines: plain, folis: () => { throw new Error('read too much'); }, rels: () => { throw new Error('read too much'); } }) });
  assert.deepEqual(await lean.core.bundleFacts(OS), { bundles: [], lines: {}, foLines: {}, returnLines: {}, returnExpected: {} });
  await assert.rejects(org.core.bundleFacts("x'"), { code: 400 });
});

// A fulfillment or return order is checked against the order it's on, not the one the body names: a crafted call naming an
// order with no bundles can't take the parts of another order's bundle.
test('bundleFacts refuses a fulfillment or return order that isn’t on the order', async () => {
  const OTHER = id18('1Os', 2000), plain = LINES.map(({ MainOrderItemSummaryId, ...l }) => l);
  const org = (over) => fakeOrg({ objects, schema: SCHEMA, queries: queries(over) });
  await assert.rejects(org({ lines: plain, fos: [{ Id: FO, OrderSummaryId: OTHER }] }).core.bundleFacts(OS, { fulfillmentOrderId: FO }), (e) => e.code === 400 && /isn.t on this order/.test(e.message));
  await assert.rejects(org({ lines: plain, ros: [{ Id: RO, OrderSummaryId: OTHER }] }).core.bundleFacts(OS, { returnOrderId: RO }), (e) => e.code === 400 && /isn.t on this order/.test(e.message));
  await assert.rejects(org({ ros: [] }).core.bundleFacts(OS, { returnOrderId: RO }), (e) => e.code === 400);
  assert.equal((await org({}).core.bundleFacts(OS, { fulfillmentOrderId: FO })).bundles.length, 1);
  const none = fakeOrg({ objects, schema: { ...SCHEMA, OrderItemSummary: OIS }, queries: queries({ lines: plain, fos: () => { throw new Error('read too much'); } }) });
  assert.deepEqual((await none.core.bundleFacts(OS, { fulfillmentOrderId: FO })).bundles, [], 'an org without bundles has nothing to check');
});

test('bundle parts from ProductRelatedComponent', async () => {
  const prc = [{ Id: id18('0dS', 1), ChildProductId: id18('01t', 1), ChildProduct: { Name: 'Trailhead 2 tent', StockKeepingUnit: 'NW-TENT' }, Quantity: 1, DoesBundlePriceIncludeChild: true, QuantityScaleMethod: 'Proportional',
    ParentProductRole: 'Bundle', ChildProductRole: 'BundleComponent', IsDefaultComponent: true, Sequence: 1, ProductRelationshipTypeId: id18('0yo', 1) },
  { Id: id18('0dS', 2), ChildProductId: id18('01t', 2), ChildProduct: { Name: 'Trail guide' }, Quantity: 1, DoesBundlePriceIncludeChild: false, QuantityScaleMethod: 'Constant', IsDefaultComponent: true, Sequence: 2 },
  { Id: id18('0dS', 3), ChildProductId: id18('01t', 3), ChildProduct: { Name: 'Optional mat' }, Quantity: 1, IsDefaultComponent: false, Sequence: 3 }];
  const { core } = fakeOrg({ objects, schema: SCHEMA, queries: [[/FROM ProductRelatedComponent WHERE ParentProductId = '01t000000000000009'/, prc]] });
  const r = await core.route(`/api/cs/bundle/${P}`);
  assert.deepEqual(r.parts, [
    { productId: id18('01t', 1), name: 'Trailhead 2 tent', sku: 'NW-TENT', quantity: 1, included: true, scale: 'Proportional', mainRole: 'Bundle', partRole: 'BundleComponent', componentId: id18('0dS', 1), relationshipTypeId: id18('0yo', 1) },
    { productId: id18('01t', 2), name: 'Trail guide', sku: null, quantity: 1, included: false, scale: 'Constant', mainRole: 'Bundle', partRole: 'BundleComponent', componentId: id18('0dS', 2), relationshipTypeId: null }]);
  await assert.rejects(core.route('/api/cs/bundle/nope'), { code: 400 });
});

test('the catalog search marks bundles, configurable bundles and sets', async () => {
  const PB = id18('01s', 1), schema = { ...SCHEMA, PricebookEntry: [...f('Id', 'UnitPrice', 'CurrencyIsoCode'), ref('Pricebook2Id', 'Pricebook2', 'Pricebook2'), ref('Product2Id', 'Product2', 'Product2')],
    Product2: [...f('Id', 'Name', 'ProductCode', 'StockKeepingUnit', 'Family', 'IsActive', 'Type', 'ConfigureDuringSale')] };
  const row = (n, name, type, cfg = null) => ({ Id: id18('01u', n), UnitPrice: 10 * n, Pricebook2Id: PB, Product2Id: id18('01t', n), Product2: { Name: name, ProductCode: `K${n}`, StockKeepingUnit: `K${n}`, Type: type, ConfigureDuringSale: cfg }, CurrencyIsoCode: 'USD' });
  const { core } = fakeOrg({ objects: [...objects, 'PricebookEntry'], schema, queries: [[/FROM PricebookEntry/, [row(1, 'Camp kit', 'Bundle'), row(2, 'Build-a-kit', 'Bundle', 'Allowed'), row(3, 'Kit set', 'Set'), row(4, 'Kit bag', null)]]] });
  const r = await core.route(`/api/cs/products?q=kit&pricebook=${PB}`);
  assert.deepEqual(r.list.map((x) => [x.name, x.bundle ?? null, x.why ?? null]), [['Camp kit', 'ok', null], ['Build-a-kit', 'configurable', 'Order on Behalf Of can’t configure this bundle'],
    ['Kit set', 'set', 'A set can’t be ordered here'], ['Kit bag', null, null]]);
  // A B2C Commerce store's catalog (Order Management's search failed): no bundle or set can be ordered there.
  const b2ce = fakeOrg({ objects: [...objects, 'PricebookEntry'], schema, queries: [[/FROM WebStore WHERE Id/, [{ Id: WS, Type: 'B2CE' }]], [/FROM PricebookEntry/, [row(1, 'Camp kit', 'Bundle'), row(3, 'Kit set', 'Set'), row(4, 'Kit bag', null)]]] });
  const c = await b2ce.core.route(`/api/cs/products?q=kit&pricebook=${PB}&store=${WS}`);
  assert.deepEqual(c.list.map((x) => [x.name, x.bundle ?? null]), [['Camp kit', 'unsupported'], ['Kit set', 'unsupported'], ['Kit bag', null]]);
});
