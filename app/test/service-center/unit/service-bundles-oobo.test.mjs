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
// New order and bundles: Order Management's product search marks a bundle (its parts from the details' childItems) and
// refuses one a B2C Commerce store or Order on Behalf Of can't sell; the cart's parts sit under their bundle and aren't
// compared with what was entered; and the sample org places an order with a bundle.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeOrg } from "../../support/fake-org.mjs";
import { cartBreakdown } from "../../../public/composition/om-core.js";
import { cartMismatch } from "../../../public/service-center/oobo.js";
import { whyNot } from "../../../public/service-center/panel-kit.js";
import { createDemo } from "../../../public/service-center/demo.js";

const f = (...names) => names.map((name) => ({ name }));
const id18 = (p, n) => p + String(n).padStart(18 - p.length, '0');
const WS = id18('0ZE', 1), ACC = id18('001', 1), P1 = id18('01t', 1), P2 = id18('01t', 2), P3 = id18('01t', 3), P4 = id18('01t', 4);
const SCHEMA = { WebStore: [...f('Id', 'Name', 'Type')], Product2: [...f('Id', 'Name', 'Type', 'ConfigureDuringSale', 'StockKeepingUnit')] };
const OM = `/commerce/order-management/webstores/${WS}/products`;
function org(type, classOf = (c) => c) {
  const hit = (sku, name, productClass) => ({ stockKeepingUnit: sku, name, productClass: classOf(productClass) });
  const details = { KIT1: { productId: P1, name: 'Camp kit', stockKeepingUnit: 'KIT1', productClass: classOf('Bundle'), unitPrice: 249, childItems: [{ productId: P2, name: 'Tent', stockKeepingUnit: 'TENT', quantity: 1 }, { productId: id18('01t', 5), name: 'Fuel', stockKeepingUnit: 'FUEL', quantity: 2 }] },
    CFG: { productId: P3, name: 'Build a kit', stockKeepingUnit: 'CFG', productClass: classOf('Bundle'), unitPrice: 99 }, SET1: { productId: P4, name: 'Kit set', stockKeepingUnit: 'SET1', productClass: classOf('Set'), unitPrice: 59 } };
  return fakeOrg({ objects: Object.keys(SCHEMA), schema: SCHEMA,
    gets: [[new RegExp(`^${OM}\\?`), { products: [hit('KIT1', 'Camp kit', 'Bundle'), hit('CFG', 'Build a kit', 'Bundle'), hit('SET1', 'Kit set', 'Set')], totalRecordsFound: 3 }],
      [new RegExp(`^${OM}/(\\w+)\\?`), (p) => details[p.match(/products\/(\w+)\?/)[1]]]],
    queries: [[/FROM WebStore WHERE Id/, [{ Id: WS, Name: 'Northwind', Type: type }]],
      [/FROM Product2 WHERE Id IN/, [{ Id: P1, Type: 'Bundle', ConfigureDuringSale: 'NotAllowed' }, { Id: P3, Type: 'Bundle', ConfigureDuringSale: 'Allowed' }, { Id: P4, Type: 'Set' }]]] });
}

test('Order Management’s search shows a bundle with its parts, and what can’t be sold here', async () => {
  const { core } = org('B2C'), r = await core.route(`/api/cs/products?q=kit&store=${WS}&account=${ACC}`);
  assert.deepEqual(r.list.map((x) => [x.name, x.kind, x.bundle, x.why]), [['Camp kit', 'Bundle', 'ok', null], ['Build a kit', 'Bundle', 'configurable', 'Order on Behalf Of can’t configure this bundle'],
    ['Kit set', 'Set', 'set', 'A set can’t be ordered here']]);
  assert.deepEqual(r.list[0].parts, [{ productId: P2, name: 'Tent', sku: 'TENT', quantity: 1 }, { productId: id18('01t', 5), name: 'Fuel', sku: 'FUEL', quantity: 2 }]);
});

test('a B2C Commerce store can’t sell a bundle, whatever its search calls it', async () => {
  const { core } = org('B2CE', () => 'Simple'), r = await core.route(`/api/cs/products?q=kit&store=${WS}&account=${ACC}`);
  assert.deepEqual(r.list.map((x) => [x.name, x.bundle, x.why]), [['Camp kit', 'unsupported', 'Bundles can’t be ordered in a B2C Commerce store'], ['Build a kit', 'unsupported', 'Bundles can’t be ordered in a B2C Commerce store'],
    ['Kit set', 'unsupported', 'Bundles can’t be ordered in a B2C Commerce store']]);
  assert.equal(whyNot({ ...r.list[0] }, { type: 'B2CE' }), 'Bundles can’t be ordered in a B2C Commerce store');
  // Whatever the search said (its store type unreadable, say), the page knows the store and refuses there.
  assert.equal(whyNot({ name: 'Camp kit', productId: P1, bundle: 'ok', why: null }, { type: 'B2CE' }), 'Bundles can’t be ordered in a B2C Commerce store');
  assert.equal(whyNot({ name: 'Camp kit', productId: P1, bundle: 'ok', why: null }, { type: 'B2C' }), null);
});

test('a cart’s bundle parts sit under it and aren’t compared with what was entered', () => {
  const bd = cartBreakdown({ items: [{ Id: 'a', Product2Id: 'p', Quantity: 2, SalesPrice: 249, TotalPrice: 498 }, { Id: 'b', ParentCartItemId: 'a', Product2Id: 'q', Quantity: 4, SalesPrice: 0, TotalPrice: 0 }] });
  assert.deepEqual(bd.lines.map((l) => l.partOf ?? null), [null, 'a']);
  assert.deepEqual(cartMismatch([{ productId: 'p', name: 'Kit', quantity: '2' }], bd), []);
});

test('the sample org places a new order with a bundle, parts and all', async () => {
  const demo = createDemo({ latency: false }), act = (b) => demo.route('/api/cs/action', { method: 'POST', body: JSON.stringify(b) });
  const AVERY = 'DACC00000000001', STORE = 'D0ZE00000000001';
  const kit = (await demo.route(`/api/cs/products?q=kit&store=${STORE}&account=${AVERY}`)).list.find((x) => x.name === 'Summit camp kit');
  const { cartId } = await act({ op: 'cart.build', storeId: STORE, accountId: AVERY, lines: [{ productId: kit.productId, quantity: 1 }] });
  const base = { storeId: STORE, accountId: AVERY };
  const co = await act({ op: 'checkout.start', ...base, cartId });
  const priced = await act({ op: 'checkout.update', ...base, checkoutId: co.checkoutId, address: { name: 'Avery Chen', street: '1408 Barton Springs Rd', city: 'Austin', state: 'TX', postalCode: '78704', country: 'US' } });
  const approval = { checkoutId: co.checkoutId, total: priced.totals.total, currency: priced.totals.currency, confirm: true };
  await act({ op: 'checkout.pay', ...base, ...approval, card: { number: '4242424242424242', cvv: '123', month: 12, year: 2030, holder: 'Avery Chen' }, billing: { street: '1408 Barton Springs Rd', city: 'Austin', country: 'US' } });
  const placed = await act({ op: 'checkout.place', ...base, ...approval });
  const o = (await demo.route(`/api/cs/placed?ref=${placed.orderReferenceNumber}`)).summary, d = await demo.route(`/api/cs/order/${o.Id}`);
  assert.deepEqual(d.bundles.map((b) => [b.name, b.lines.length]), [['Summit camp kit', 6]]);
  assert.equal(d.lines.find((l) => l.name === 'Camp chair').unitPrice, 35);
});

test('an exchange’s replacement bundle brings its parts, and only the bundle is compared', async () => {
  globalThis.document ??= { activeElement: null }; // keepFocus() looks at the focused field; there is none here
  const { hooks, S } = await import("../../../public/service-center/ui.js"), { priceReplacements } = await import("../../../public/service-center/exchange.js");
  const d = { store: { id: 'S1', type: 'B2C' }, order: { AccountId: 'A1' } }, p = { f: { repl: [{ productId: 'K', name: 'Kit', quantity: '1' }] }, cart: null };
  S.panel = p;
  hooks.j = async (url, opts) => { const b = opts?.body ? JSON.parse(opts.body) : null;
    if (b?.op === 'cart.build') return { cartId: 'C1', failed: [] };
    if (b?.op === 'cart.price') return { pricingOp: null };
    return { items: [{ Id: 'i1', Product2Id: 'K', Quantity: 1, Type: 'Product' }, { Id: 'i2', Product2Id: 'T', Quantity: 2, Type: 'Product', ParentCartItemId: 'i1' }], pricing: { status: 'Complete' } }; };
  hooks.render = () => {};
  await priceReplacements(d, p);
  assert.deepEqual(p.cart.mismatch, []);
});
