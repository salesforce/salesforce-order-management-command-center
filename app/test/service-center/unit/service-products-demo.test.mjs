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
// The sample data behind making a B2C Commerce product's Salesforce products (?demo=1): its B2C Commerce store's search
// shows a family Salesforce has no products for as it shows any other, with its stock by SKU and its price, and a click makes
// its products through the same gate the org gets (om-actions.js product.create). Then the search finds it with its products,
// and a cart takes them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDemo } from "../../../public/service-center/demo.js";
import { whyNot, makeable, makeAt, hitBlock, productResults, newStock } from "../../../public/service-center/panel-kit.js";
import { installDom } from "../../support/fake-dom.mjs";

const ACC = 'DACC00000000001', B2CE = { id: 'D0ZE00000000003', type: 'B2CE' }, LIGHTNING = { id: 'D0ZE00000000001', type: 'B2C' };
function setup() {
  const demo = createDemo({ latency: false });
  const act = (b) => demo.route('/api/cs/action', { method: 'POST', body: JSON.stringify(b) });
  const search = (store, q = 'ridge') => demo.route(`/api/cs/products?${new URLSearchParams({ q, store: store.id, account: ACC })}`);
  return { demo, act, search };
}
const bibOf = (r) => r.list.find((x) => x.parentName === 'Women’s Ridge bib');

test('a B2C Commerce store sells a family Salesforce has no products for, with stock by SKU, that a click can make products for', async () => {
  const { demo, search } = setup();
  const bib = bibOf(await search(B2CE));
  assert.ok(bib, 'its search finds the family');
  assert.equal(bib.productId, null);
  assert.deepEqual(bib.variants.map((v) => [v.sku, v.productId]), [['NW-5120-XS', null], ['NW-5120-S', null], ['NW-5120-M', null], ['NW-5120-L', null], ['NW-5120-XL', null]]);
  assert.equal(whyNot(bib, B2CE), 'B2C Commerce sells it, but there’s no Salesforce product for it, so it can’t go in a cart.', 'what it says where nothing can make them');
  assert.ok(makeable(bib, B2CE));
  assert.equal(bibOf(await search(LIGHTNING)), undefined, 'a Lightning store doesn’t sell it');
  // Omnichannel Inventory knows its SKUs, products or not.
  const st = await demo.route(`/api/cs/availability?${new URLSearchParams({ store: B2CE.id, skus: 'NW-5120-XS,NW-5120-M' })}`);
  assert.ok(Object.values(st.bySku).every((x) => x.known && x.qty > 0), JSON.stringify(st.bySku));
});

test('the click makes a product for every size, once, and the search then finds them', async () => {
  const { act, search } = setup();
  const r = await act({ op: 'product.create', store: B2CE.id, account: ACC, sku: 'NW-5120-XS', confirm: true });
  assert.equal(r.created.length, 5);
  assert.ok(r.created.every((c) => /^DP1\d{12}$/.test(c.productId)), JSON.stringify(r.created));
  const bib = bibOf(await search(B2CE));
  assert.deepEqual(bib.variants.map((v) => v.productId), r.created.map((c) => c.productId));
  assert.equal(bib.productId, r.created[0].productId);
  assert.equal(whyNot(bib, B2CE), null);
  assert.equal(makeable(bib, B2CE), false);
  // Once is enough: a second click makes nothing and says which products it has.
  const again = await act({ op: 'product.create', store: B2CE.id, account: ACC, sku: 'NW-5120-L', confirm: true });
  assert.deepEqual(again.created, []);
  assert.deepEqual(Object.values(again.existing), r.created.map((c) => c.productId));
  assert.equal((await search(B2CE, 'NW-5120')).list.filter((x) => /Ridge/.test(x.name)).length, 1, 'still one family, not five products');
  // A cart takes the new products, at B2C Commerce's price.
  const { cartId } = await act({ op: 'cart.build', storeId: B2CE.id, accountId: ACC, lines: [{ productId: r.created[2].productId, quantity: 2 }] });
  assert.ok(cartId);
});

test('only a B2C Commerce store’s products are made, and only with a click’s confirm', async () => {
  const { act } = setup();
  await assert.rejects(act({ op: 'product.create', store: LIGHTNING.id, account: ACC, sku: 'NW-5120-XS', confirm: true }), /only a B2C Commerce store/);
  await assert.rejects(act({ op: 'product.create', store: B2CE.id, account: ACC, sku: 'NW-5120-XS' }), /confirm/);
  assert.deepEqual(makeAt({ store: B2CE, order: { AccountId: ACC } }), { store: B2CE, at: { store: B2CE.id, account: ACC } });
  assert.equal(makeAt({ store: LIGHTNING, order: { AccountId: ACC } }), null);
});

// The search row as Edit, Swap and Exchange draw it (productResults): one with no Salesforce product is drawn as one with,
// its stock by SKU and its price, enabled, with no red line.
test('in a search, a product with no Salesforce product looks like one that has one', async () => {
  installDom();
  const { demo, search } = setup(), r = await search(B2CE), bib = bibOf(r), pack = r.list.find((x) => x.name === 'Ridge 28L daypack');
  const st = newStock(), d = { store: B2CE, order: { AccountId: ACC } };
  const p = { f: { presults: [bib, pack], stock: st } };
  Object.assign(st, { at: { name: 'Northwind DCs' } });
  Object.assign(st.bySku, (await demo.route(`/api/cs/availability?${new URLSearchParams({ store: B2CE.id, skus: [bib.sku, pack.sku].join(',') })}`)).bySku);
  const ul = productResults(p, { search() {}, block: (x) => hitBlock(d, x), make: makeAt(d), add() {} });
  const rows = ul.all().filter((e) => e.tagName === 'BUTTON' && /\bpresult\b/.test(e.className));
  assert.equal(rows.length, 2);
  const look = (b) => ({ unsold: /unsold/.test(b.className), disabled: !!b.disabled, red: b.all().some((e) => /err-inline/.test(e.className)),
    stock: b.all().find((e) => /\bstock\b/.test(e.className))?.textContent ?? null, price: b.all().find((e) => e.className === 'price')?.textContent ?? null });
  const [a, b] = rows.map(look);
  assert.deepEqual(a, { unsold: false, disabled: false, red: false, stock: `${st.bySku[bib.sku].qty} available`, price: '$229.00' });
  assert.deepEqual(Object.keys(a), Object.keys(b));
  assert.deepEqual([b.unsold, b.disabled, b.red], [false, false, false]);
  assert.ok(b.stock && b.price, 'the product that has one, drawn the same way');
});
