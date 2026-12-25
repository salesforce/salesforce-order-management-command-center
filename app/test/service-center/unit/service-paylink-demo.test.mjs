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
// The sample org's Pay Now links (?demo=1): two stores offer them, a link is made and disabled through the real gate, a
// second can't be made while one is active, the customer's page lists their links (without addresses), and paying the link on
// the stand-in page places the order.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDemo } from "../../../public/service-center/demo.js";
import { route } from "../../../public/service-center/routes.js";

import { AVERY, base, ready } from "../../support/paylink-ready.mjs";

test('two stores offer Pay Now links, and the B2B store, with no gateway, does not', async () => {
  const demo = createDemo({ latency: false });
  const st = await demo.route(`/api/cs/stores?account=${AVERY}`);
  assert.deepEqual(st.stores.filter((s) => s.payLink).map((s) => s.name), ['Northwind Store', 'Northwind on B2C Commerce']);
  assert.ok(st.stores.filter((s) => !s.payment).every((s) => !s.payLink));
});

test('a link is made for the cart, can’t be doubled, and is disabled', async () => {
  const { demo, act, cartId, checkoutId, total } = await ready();
  const make = (b = {}) => act({ op: 'paylink.create', ...base, cartId, checkoutId, expires: '7d', total, currency: 'USD', confirm: true, ...b });
  await assert.rejects(make({ total: total + 5 }), /total changed/);
  const r = await make();
  assert.equal(r.link.status, 'Active');
  assert.match(r.link.url, /^#\/paynow-demo\/D0pl\d+$/);
  await assert.rejects(make(), /already has an active link/);
  assert.equal((await demo.route(`/api/cs/paylink/${r.link.id}`)).url, r.link.url);
  const list = await demo.route(`/api/cs/paylinks/${AVERY}`);
  assert.ok(list.links.some((l) => l.id === r.link.id) && list.links.every((l) => !('url' in l)));
  await act({ op: 'paylink.disable', linkId: r.link.id });
  assert.equal((await demo.route(`/api/cs/paylink/${r.link.id}`)).status, 'Disabled');
  await assert.rejects(act({ op: 'paylink.disable', linkId: r.link.id }), /nothing to disable/);
  assert.equal((await make()).link.status, 'Active', 'with the first disabled, another can be made');
});

test('a stored Pay Now link protects its cart and checkout until the link is disabled', async () => {
  const { demo, act, cartId, checkoutId, total } = await ready();
  const { link } = await act({ op: 'paylink.create', ...base, cartId, checkoutId, expires: '24h', total, currency: 'USD', confirm: true });
  for (const op of ['cart.price', 'cart.discard', 'checkout.start', 'checkout.update', 'checkout.place']) {
    await assert.rejects(act({ op, ...base, cartId, checkoutId, total, currency: 'USD', confirm: true }), /active link/);
  }
  const cart = await demo.route(`/api/cs/cart/${cartId}`);
  await assert.rejects(act({ op: 'cart.update', ...base, cartId, items: [{ cartItemId: cart.items[0].Id, quantity: 2 }] }), /active link/);
  await assert.rejects(act({ op: 'cart.build', ...base, replaceCartId: cartId, lines: [{ productId: cart.items[0].Product2Id, quantity: 2 }] }), /active link/);
  assert.equal((await demo.route(`/api/cs/cart/${cartId}`)).cart.GrandTotalAmount, total);
  await act({ op: 'paylink.disable', linkId: link.id });
  assert.equal((await act({ op: 'cart.discard', ...base, cartId })).deleted, true);
});

test('the customer pays on the stand-in page and the order is placed', async () => {
  const { demo, act, cartId, checkoutId, total } = await ready();
  const { link } = await act({ op: 'paylink.create', ...base, cartId, checkoutId, expires: '24h', total, currency: 'USD', confirm: true });
  assert.deepEqual(route(link.url.replace(/^#\/?/, '#/')), { acc: null, paynow: link.id });
  const before = (await demo.route(`/api/service/customer/${AVERY}`)).orders.length;
  const r = await act({ op: 'paylink.demopay', linkId: link.id });
  assert.equal(r.placed, true);
  assert.equal((await demo.route(`/api/cs/paylink/${link.id}`)).status, 'Paid');
  assert.equal((await demo.route(`/api/service/customer/${AVERY}`)).orders.length, before + 1);
  await assert.rejects(act({ op: 'paylink.demopay', linkId: link.id }), /can’t be paid any more/);
});

test('a customer has past links to show: paid, expired and disabled', async () => {
  const demo = createDemo({ latency: false });
  const { links } = await demo.route('/api/cs/paylinks/DACC00000000002');
  assert.deepEqual(links.map((l) => l.status).sort(), ['Disabled', 'Expired', 'Paid']);
});
