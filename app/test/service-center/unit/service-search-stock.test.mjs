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
// Every product search shows stock beside its hits: Edit, Swap and Exchange as New order does, from the store's inventory
// source (GET /api/cs/availability), asked once per SKU and never holding up the results.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from "../../support/fake-dom.mjs";

const dom = installDom();
const { S, hooks } = await import("../../../public/service-center/ui.js");
const { productSearch, newStock, askStock } = await import("../../../public/service-center/panel-kit.js");
const { renderWork, openPanel, availableActions } = await import("../../../public/service-center/order.js");
const { createDemo } = await import("../../../public/service-center/demo.js");

const wait = (ms = 300) => new Promise((r) => setTimeout(r, ms)); // the search waits 250 ms for typing to stop
const drawn = () => { const el = dom.root(); renderWork(el); return el.all(); };
const results = (els) => els.filter((e) => e.className.split(' ').includes('presult'));

async function editOn(route = null) {
  const demo = createDemo({ latency: false }), urls = [];
  hooks.j = async (url, opts) => { urls.push(url); return route ? route(url, opts, demo) : demo.route(url, opts); };
  hooks.render = () => {};
  hooks.go = () => {};
  const svc = await demo.route('/api/service/customer/DACC00000000001');
  S.cust = { id: 'DACC00000000001', svc, err: {} };
  for (const o of svc.orders) {
    const d = await demo.route(`/api/cs/order/${o.Id}`);
    if (d.store?.type === 'B2C' && availableActions(d).order.includes('edit')) { S.order = { id: d.order.Id, data: d, error: null }; S.panel = null; openPanel('edit'); return { d, p: S.panel, urls }; }
  }
  throw new Error('no sample order has Edit open in a B2C store');
}

test('Edit’s search shows stock beside each hit', async () => {
  const { d, p } = await editOn();
  productSearch(p, d, 'pack');
  await wait();
  const hits = results(drawn());
  assert.ok(hits.length >= 1);
  for (const x of hits) assert.ok(x.all().some((e) => e.className.split(' ').includes('stock')), x.textContent);
  S.panel = null;
});

test('stock is asked once per SKU and never holds up the results', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const { d, p, urls } = await editOn(async (url, opts, demo) => { if (url.startsWith('/api/cs/availability')) await gate; return demo.route(url, opts); });
  productSearch(p, d, 'pack');
  await wait();
  assert.ok(p.f.presults?.length, 'the results are in while stock is still being read');
  release();
  await wait(20);
  productSearch(p, d, 'pack');
  await wait();
  const asks = urls.filter((u) => u.startsWith('/api/cs/availability'));
  assert.equal(asks.length, 1, 'the same SKUs aren’t asked again');
  assert.ok(new URLSearchParams(asks[0].split('?')[1]).get('store'), 'from the order’s store');
  S.panel = null;
});

test('a failed stock read keeps the results', async () => {
  const { d, p } = await editOn(async (url, opts, demo) => { if (url.startsWith('/api/cs/availability')) throw new Error('OCI is down'); return demo.route(url, opts); });
  productSearch(p, d, 'pack');
  await wait();
  assert.ok(p.f.presults?.length);
  assert.match(p.f.stock.note, /OCI is down/);
  S.panel = null;
});

test('an answer that comes too late leaves its SKUs to be asked again', async () => {
  const st = newStock();
  hooks.render = () => {};
  hooks.j = async () => { st.seq += 10; return { available: true, at: { name: 'X' }, bySku: { A: { known: true, qty: 3 } } }; }; // newer asks went out meanwhile
  await askStock(st, '0ZE000000000000001', ['A'], () => true);
  assert.ok(!('A' in st.bySku), 'not marked as asked forever');
  const asked = [];
  hooks.j = async (url) => { asked.push(url); return { available: true, at: { name: 'X' }, bySku: { A: { known: true, qty: 3 } } }; };
  await askStock(st, '0ZE000000000000001', ['A'], () => true);
  assert.equal(asked.length, 1);
  assert.equal(st.bySku.A.qty, 3);
});
