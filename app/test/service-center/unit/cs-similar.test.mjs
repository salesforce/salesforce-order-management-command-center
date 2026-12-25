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
// What a customer bought, and products like it in the store (csSimilar, GET /api/cs/similar/:account): their order lines,
// then Order Management's product search by each recent product's category, else its product family, else its first words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeOrg } from "../../support/fake-org.mjs";

const ref = (name, relationshipName, ...referenceTo) => ({ name, relationshipName, referenceTo });
const f = (...names) => names.map((name) => ({ name }));
const id18 = (p, n) => p + String(n).padStart(18 - p.length, '0');
const ACC = id18('001', 1), WS = id18('0ZE', 1), P = (n) => id18('01t', n);
const OM = `/commerce/order-management/webstores/${WS}/products`;

const schema = {
  OrderItemSummary: [...f('Id', 'TypeCode', 'QuantityOrdered', 'CreatedDate'), ref('OrderSummaryId', 'OrderSummary', 'OrderSummary'), ref('Product2Id', 'Product2', 'Product2')],
  OrderSummary: [...f('Id', 'CreatedDate'), ref('AccountId', 'Account', 'Account'), ref('SalesStoreId', 'SalesStore', 'WebStore')],
  Product2: [...f('Id', 'Name', 'StockKeepingUnit', 'Family')],
  ProductCategoryProduct: [...f('Id'), ref('ProductId', 'Product', 'Product2'), ref('ProductCategoryId', 'ProductCategory', 'ProductCategory')],
  ProductCategory: [...f('Id', 'Name', 'CatalogId')], WebStoreCatalog: [...f('Id', 'ProductCatalogId', 'SalesStoreId')], WebStore: [...f('Id', 'Name')],
};
const line = (n, name, sku, family, day, qty = 1) => ({ Product2Id: P(n), Product2: { Name: name, StockKeepingUnit: sku, Family: family }, QuantityOrdered: qty, CreatedDate: `2026-10-${day}T10:00:00.000+0000` });
const BOUGHT = [line(1, 'Headlamp 400', 'HL-400', 'Lighting', 20), line(2, 'Ridge 28L daypack', 'RD-28', 'Packs', 10, 2), line(2, 'Ridge 28L daypack', 'RD-28', 'Packs', 2),
  line(3, 'Trail cap', 'TC-1', null, '05'), line(4, 'Bivy sack', 'BV-1', 'Shelter', '01')];
const hit = (n, name, sku, extra = {}) => ({ n, name, sku, ...extra });
// searchTerm → hits; every hit's details price it. A hit can be a variant of something bought (`variantOf`).
const SEARCH = {
  Headlamps: [hit(1, 'Headlamp 400', 'HL-400'), hit(5, 'Headlamp 600', 'HL-600'), hit(6, 'Camp lantern', 'LN-1'), hit(7, 'Headlamp 400 Red', 'HL-400R', { variantOf: 1 })],
  Packs: [], 'Ridge 28L': [hit(8, 'Ridge 32L daypack', 'RD-32'), hit(9, 'Ridge hip belt', 'RD-HB')],
  'Trail cap': [hit(10, 'Trail cap XL', 'TC-2'), hit(11, 'Sun hat', 'SH-1'), hit(12, 'Beanie', 'BN-1'), hit(13, 'Neck gaiter', 'NG-1'), hit(14, 'Visor', 'VS-1')],
};
function org({ bought = BOUGHT, categories = [{ ProductId: P(1), ProductCategory: { Name: 'Headlamps' } }], search = SEARCH } = {}) {
  const terms = [];
  const all = Object.values(search).flat();
  const o = fakeOrg({ schema, objects: Object.keys(schema), queries: [
    [/FROM OrderItemSummary WHERE OrderSummary\.AccountId = /, bought],
    [/FROM OrderSummary WHERE AccountId = /, [{ SalesStoreId: WS }]],
    [/FROM ProductCategory WHERE CatalogId IN \(SELECT ProductCatalogId FROM WebStoreCatalog/, [{ Id: '0ZG000000000000001' }]],
    [/FROM ProductCategoryProduct WHERE ProductId IN/, categories],
    [/FROM WebStore WHERE Id/, [{ Id: WS, Name: 'Alpine' }]]],
    gets: [
      [new RegExp(`^${OM}\\?`), (p) => { const term = new URLSearchParams(p.split('?')[1]).get('searchTerm'); terms.push(term);
        return { success: true, errors: [], products: (search[term] || []).map((x) => ({ name: x.name, productClass: 'Simple', stockKeepingUnit: x.sku })) }; }],
      [new RegExp(`^${OM}/([^?]+)\\?`), (p) => { const x = all.find((y) => y.sku === decodeURIComponent(p.match(/products\/([^?]+)/)[1]));
        return { success: true, errors: [], productId: P(x.n), stockKeepingUnit: x.sku, name: x.name, productClass: 'Simple', unitPrice: 10 + x.n, listPrice: null, attributes: [],
          variants: x.variantOf ? [{ productId: P(x.n), stockKeepingUnit: x.sku, unitPrice: 10, variationValues: {} }, { productId: P(x.variantOf), stockKeepingUnit: 'HL-400', unitPrice: 10, variationValues: {} }] : [] }; }]] });
  return { ...o, terms };
}
const similar = (o, store = WS) => o.core.route(`/api/cs/similar/${ACC}${store ? `?store=${store}` : ''}`);

test('bought products come newest first, products only, a product once', async () => {
  const o = org(), r = await similar(o);
  assert.match(o.soql().find((q) => /FROM OrderItemSummary/.test(q)), /TypeCode = 'Product'/);
  assert.deepEqual(r.bought.map((x) => [x.name, x.sku, x.quantity]), [['Headlamp 400', 'HL-400', 1], ['Ridge 28L daypack', 'RD-28', 3], ['Trail cap', 'TC-1', 1], ['Bivy sack', 'BV-1', 1]]);
  assert.equal(r.bought[0].at, '2026-10-20T10:00:00.000+0000');
});

test('the three newest are searched by category first, then product family, then their first two words', async () => {
  const o = org();
  await similar(o);
  assert.deepEqual([...o.terms].sort(), ['Headlamps', 'Packs', 'Ridge 28L', 'Trail cap'], 'Bivy sack, the fourth, isn’t searched');
  assert.ok(o.terms.indexOf('Packs') < o.terms.indexOf('Ridge 28L'), 'a product’s own terms go in turn');
  assert.ok(o.calls.filter((c) => c.startsWith(`${OM}?`)).every((c) => c.includes('pageSize=6')));
});

test('nothing they bought comes back, and there are at most six', async () => {
  const r = await similar(org());
  const ids = r.suggestions.map((x) => x.productId);
  assert.equal(r.suggestions.length, 6);
  assert.equal(new Set(ids).size, 6);
  for (const n of [1, 2, 3, 4, 7]) assert.ok(!ids.includes(P(n)), `product ${n}`);
  assert.deepEqual(r.suggestions.slice(0, 3).map((x) => [x.name, x.because]), [['Headlamp 600', 'Headlamp 400'], ['Ridge 32L daypack', 'Ridge 28L daypack'], ['Trail cap XL', 'Trail cap']],
    'each bought product gets a turn before any gets a second');
  assert.ok(r.suggestions.every((x) => x.sku && x.price != null));
});

test('the store is the one asked for, else their latest order’s', async () => {
  const o = org(), r = await similar(o, null);
  assert.ok(o.soql().some((q) => /SELECT SalesStoreId FROM OrderSummary WHERE AccountId = /.test(q)));
  assert.deepEqual(r.store, { id: WS, name: 'Alpine' });
});

test('a customer who bought nothing gets nothing, and says so', async () => {
  const o = org({ bought: [] }), r = await similar(o);
  assert.deepEqual([r.bought, r.suggestions], [[], []]);
  assert.match(r.note, /hasn’t bought anything/);
  assert.deepEqual(o.terms, []);
});

test('the route refuses bad Ids', async () => {
  const o = org();
  await assert.rejects(o.core.route('/api/cs/similar/nope'), /Bad Id/);
  await assert.rejects(o.core.route(`/api/cs/similar/${ACC}?store=x`), /Bad Id/);
});

// ---------- after review ----------
test('the category step’s queries are ones a real org runs: no relationship on a semi-join’s left', async () => {
  const o = org();
  await similar(o);
  const q = o.soql().find((x) => /FROM ProductCategoryProduct/.test(x));
  assert.ok(!/ProductCategory\.CatalogId IN \(SELECT/.test(q), q);
  assert.match(q, /ProductCategoryId IN \('0ZG000000000000001'\)/);
});

test('each bought product’s searches run side by side', async () => {
  // The searches answer after a pause; count how many are asked at once.
  let live = 0, most = 0;
  const gets = [];
  const o2 = fakeOrg({ schema, objects: Object.keys(schema), queries: [
    [/FROM OrderItemSummary WHERE OrderSummary\.AccountId = /, BOUGHT], [/FROM WebStore WHERE Id/, [{ Id: WS, Name: 'Alpine' }]],
    [/FROM ProductCategory WHERE CatalogId IN/, []]],
    gets: [[new RegExp(`^${OM}\\?`), async (p) => { live++; most = Math.max(most, live); gets.push(p); await new Promise((r) => setTimeout(r, 20)); live--; return { success: true, errors: [], products: [] }; }]] });
  await o2.core.route(`/api/cs/similar/${ACC}?store=${WS}`);
  assert.ok(most >= 2, `at most ${most} at once`);
  assert.ok(gets.length <= 6);
});
