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
// The customer's page lists their Pay Now links (without addresses), and the demo's stand-in pay page pays one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dom } from "../../support/edit-ships-kit.mjs";
import { until } from "../../support/store-asks.mjs";
import { base, ready } from "../../support/paylink-ready.mjs";

const { S, hooks } = await import("../../../public/service-center/ui.js");
const { createDemo } = await import("../../../public/service-center/demo.js");
const { loadCustomer } = await import("../../../public/service-center/customer.js");
const { renderCustomer } = await import("../../../public/service-center/tracker.js");
const { openPayNow } = await import("../../../public/service-center/paynow-demo.js");

const LINKED = 'DACC00000000002';

test('the customer page lists their links, newest first, with no address', async () => {
  const demo = createDemo({ latency: false }), root = dom.root();
  hooks.j = (url, opts) => demo.route(url, opts);
  Object.assign(hooks, { go: () => {}, inOrg: false, apiAccess: false, render: () => renderCustomer(root) });
  await loadCustomer(LINKED);
  await until(() => S.cust.links, 'the links');
  hooks.render();
  const card = root.all().find((e) => e.className.split(' ').includes('paylinks'));
  assert.ok(card, 'a Payment links card');
  const text = card.textContent;
  for (const s of ['Paid', 'Expired', 'Disabled']) assert.ok(text.includes(s), s);
  assert.ok(!/paynow-demo|https?:/.test(text), 'no address');
});

test('the stand-in page waits on an active link and pays it', async () => {
  const { demo, act, cartId, checkoutId, total } = await ready(), root = dom.root();
  hooks.j = (url, opts) => demo.route(url, opts);
  const { link } = await act({ op: 'paylink.create', ...base, cartId, checkoutId, expires: '24h', total, currency: 'USD', confirm: true });
  openPayNow(root, link.id);
  await until(() => root.all().some((e) => e.tagName === 'BUTTON' && !e.attributes.disabled && /pay/i.test(e.textContent)), 'the pay button');
  root.all().find((e) => e.tagName === 'BUTTON' && /pay/i.test(e.textContent)).listeners.click[0]();
  await until(() => /Paid/.test(root.textContent), 'paid');
  assert.equal((await demo.route(`/api/cs/paylink/${link.id}`)).status, 'Paid');
});
