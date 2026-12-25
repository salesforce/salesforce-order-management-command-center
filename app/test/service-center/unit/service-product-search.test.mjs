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
// Edit, Swap and Exchange find products with Order Management's search in the order's own store (its SalesStoreId), as the
// order's customer: the search New order makes. A variation picked in Edit or Swap keeps New order's option dropdowns on its
// line, and its line takes the variant's own name from its details. Only an order without a web store searches its price book.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from "../../support/fake-dom.mjs";

const dom = installDom();
const { S, hooks } = await import("../../../public/service-center/ui.js");
const { productSearch } = await import("../../../public/service-center/panel-kit.js");
const { renderWork, openPanel, panelRequest, panelMissing, availableActions } = await import("../../../public/service-center/order.js");
const { createDemo } = await import("../../../public/service-center/demo.js");

const wait = (ms = 300) => new Promise((r) => setTimeout(r, ms)); // the search waits 250 ms for typing to stop
const drawn = () => { const el = dom.root(); renderWork(el); return el.all(); };
const hit = (els, name) => els.find((e) => e.className.split(' ').includes('presult') && e.textContent.includes(name));
const dropdown = (els, label) => els.find((e) => e.tagName === 'SELECT' && e.attributes['aria-label'] === label);

test('the search is the order’s store as its customer, even when the order has a price book; without a web store, its price book', async () => {
  const asked = [], order = { Id: '1Os000000000000001', AccountId: '001000000000000001', Pricebook2Id: '01s000000000000001' };
  hooks.j = async (url) => { asked.push(Object.fromEntries(new URL(url, 'http://x').searchParams)); return { list: [], note: 'n' }; };
  hooks.render = () => {};
  for (const store of [{ id: '0ZE000000000000001', type: 'B2C' }, { id: '0ZE000000000000002', type: 'B2CE' }, null, { id: '0ZE000000000000003', type: null }]) {
    const p = { f: {} };
    S.panel = p;
    productSearch(p, { order, store }, 'jacket');
    await wait();
    assert.equal(p.f.pnote, 'n', 'the catalog fallback’s note is kept for the panel');
  }
  assert.deepEqual(asked, [{ q: 'jacket', store: '0ZE000000000000001', account: order.AccountId }, { q: 'jacket', store: '0ZE000000000000002', account: order.AccountId },
    { q: 'jacket', pricebook: order.Pricebook2Id }, { q: 'jacket', pricebook: order.Pricebook2Id }], 'a store whose WebStore couldn’t be read isn’t searched');
  S.panel = null;
});

async function orderWith(kind) {
  const demo = createDemo({ latency: false });
  hooks.j = (url, opts) => demo.route(url, opts);
  hooks.render = () => {};
  hooks.go = () => {};
  const svc = await demo.route('/api/service/customer/DACC00000000001');
  S.cust = { id: 'DACC00000000001', svc, err: {} };
  for (const o of svc.orders) {
    const d = await demo.route(`/api/cs/order/${o.Id}`);
    if (d.store?.type === 'B2C' && availableActions(d).order.includes(kind)) { S.order = { id: d.order.Id, data: d, error: null }; S.panel = null; openPanel(kind); return d; }
  }
  throw new Error(`no sample order has ${kind} open in a B2C store`);
}

test('Edit adds a variation from the store’s search, keeps its size dropdown, and sends the variant’s own name and price', async () => {
  const d = await orderWith('edit'), p = S.panel;
  productSearch(p, d, 'jacket');
  await wait();
  const els = drawn(), jacket = hit(els, 'Packable down jacket');
  assert.ok(jacket, 'the family is one hit');
  assert.match(jacket.textContent, /Size: Small, Medium, Large/);
  assert.match(jacket.textContent, /\$199\.00–\$209\.00/, 'a family shows the range of its prices');
  jacket.listeners.click[0]();
  const [a] = p.f.add;
  assert.equal(a.family, 'Packable down jacket');
  assert.match(panelMissing(p, d, panelRequest(p, d)), /Getting the details of Packable down jacket/);
  await wait(20);
  assert.equal(a.name, 'Packable down jacket - Small', 'the variant’s own name, from its details');
  const size = dropdown(drawn(), 'Size of Packable down jacket - Small');
  assert.ok(size, 'the new line has the size dropdown, named by its line');
  size.listeners.change[0]({ target: { value: 'Large' } });
  await wait(20);
  assert.deepEqual([a.sku, a.unitPrice, a.name], ['NW-4480-L', 209, 'Packable down jacket - Large']);
  p.f.reason = d.reasons[0];
  const b = panelRequest(p, d);
  assert.deepEqual(b.add.map((x) => [x.productId, x.name, x.unitPrice, x.quantity]), [[a.productId, 'Packable down jacket - Large', 209, 1]]);
  assert.equal(panelMissing(p, d, b), null);
  // Another jacket, Small, then Large: the two lines of the same variant become one.
  productSearch(p, d, 'jacket');
  await wait();
  hit(drawn(), 'Packable down jacket').listeners.click[0]();
  await wait(20);
  assert.equal(p.f.add.length, 2);
  dropdown(drawn(), 'Size of Packable down jacket - Small').listeners.change[0]({ target: { value: 'Large' } });
  assert.deepEqual(p.f.add.map((x) => [x.sku, x.quantity]), [['NW-4480-L', '2']]);
  S.order = null; S.panel = null;
});

test('a product the store won’t sell the customer is shown, greyed, with the store’s reason', async () => {
  const d = await orderWith('edit'), p = S.panel;
  productSearch(p, d, 'bivy');
  await wait();
  const bivy = hit(drawn(), 'Bivy sack');
  assert.ok(bivy.disabled);
  assert.match(bivy.textContent, /Not sold to them: Price not found\./);
  S.order = null; S.panel = null;
});

test('Swap’s replacement is a variant the agent picks on its row; the price to keep stays the swapped item’s', async () => {
  const d = await orderWith('swap'), p = S.panel, l = d.lines.find((x) => x.editable && x.cancelable > 0);
  p.f.reason = d.reasons[0]; p.f.lineId = l.id; p.f.qty = '1';
  productSearch(p, d, 'jacket');
  await wait();
  hit(drawn(), 'Packable down jacket').listeners.click[0]();
  await wait(20);
  assert.equal(p.f.price, String(l.unitPrice));
  dropdown(drawn(), 'Size of Packable down jacket - Small').listeners.change[0]({ target: { value: 'Medium' } });
  assert.match(panelMissing(p, d, panelRequest(p, d)), /Getting the details of Packable down jacket/);
  await wait(20);
  const b = panelRequest(p, d);
  assert.deepEqual([b.add.name, b.add.unitPrice], ['Packable down jacket - Medium', l.unitPrice]);
  assert.equal(panelMissing(p, d, b), null);
  S.order = null; S.panel = null;
});
