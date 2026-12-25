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
// While the store prices (Edit's and Swap's Reprice, Exchange's replacements), the panel shows where it's got to:
// priceInStore() reports each step, pricingCard() shows them done, under way or still to come, and pricingButton() turns
// without being disabled, so its focus comes back after each redraw.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from "../../support/fake-dom.mjs";

installDom();
const { hooks } = await import("../../../public/service-center/ui.js");
const { priceInStore, pricingCard, pricingButton } = await import("../../../public/service-center/panel-kit.js");

const order = (type) => ({ order: { Id: '1Os000000000000001', AccountId: '001000000000000001' }, store: { id: '0ZE000000000000001', type },
  lines: [{ id: 'L1', productId: 'P1', qty: 2 }, { id: 'L2', productId: 'P2', qty: 1 }] });
const item = (Id, Product2Id, Quantity) => ({ Id, Product2Id, Quantity, UnitAdjustedPrice: 10, TotalPriceAfterAllAdjustments: 10 * Quantity });
const stepsOf = async (d, ask, answer) => { const seen = []; hooks.j = async (url, opts) => answer(url, opts?.body ? JSON.parse(opts.body) : null); await priceInStore(d, { ...ask, step: (s) => seen.push(s) }); return seen; };

test('a copied order brought to new quantities goes cart, items, price; one left as it is goes cart alone', async () => {
  let reads = 0;
  const copy = (url, b) => (b?.op === 'reprice.start' ? { cartId: 'C1', pricingOp: 'op1' } : b?.op === 'cart.update' ? { failed: [], pricingOp: 'op2' }
    : { items: reads++ ? [item('i1', 'P1', 1), item('i2', 'P2', 1)] : [item('i1', 'P1', 2), item('i2', 'P2', 1)], pricing: { status: 'Complete' } });
  assert.deepEqual(await stepsOf(order('B2C'), { qty: { L1: 1 } }, copy), ['cart', 'items', 'price']);
  reads = 0;
  assert.deepEqual(await stepsOf(order('B2C'), {}, copy), ['cart'], 'the copy is priced as it comes: nothing to bring it to');
});

test('a cart built from the lines holds the quantities from the start: cart, then price', async () => {
  const built = (url, b) => (b?.op === 'cart.build' ? { cartId: 'C1', failed: [] } : b?.op === 'cart.price' ? {} : { items: [item('i1', 'P1', 2), item('i2', 'P2', 1)] });
  assert.deepEqual(await stepsOf(order('B2CE'), {}, built), ['cart', 'price']);
});

test('the card names the store, ticks what’s done and marks the step under way', () => {
  const steps = [['cart', 'Put the order in a cart'], ['items', 'Set the new quantities'], ['price', 'Work out prices']];
  const card = pricingCard({ store: 'Northwind Store', steps, at: 'items' }), li = card.all().filter((e) => e.tagName === 'LI');
  assert.equal(card.getAttribute('role'), 'status');
  assert.match(card.textContent, /^Pricing in Northwind Store/);
  assert.deepEqual(li.map((e) => [e.className, e.getAttribute('aria-current')]), [['done', null], ['', 'step'], ['', null]]);
  assert.ok(li[1].all().some((e) => e.className === 'spin'), 'the step under way turns');
  assert.match(pricingCard({ store: null, steps, at: 'cart' }).textContent, /^Pricing in the store/);
});

test('while it prices, the button stays enabled and keyed, says so, and a click does nothing', async () => {
  let clicks = 0;
  const go = async () => { clicks++; return 'priced'; };
  const busy = pricingButton({ key: 'reprice', busy: true, onclick: go }, 'Reprice in the store');
  assert.deepEqual([busy.disabled ?? false, busy.getAttribute('aria-disabled'), busy.dataset.key, busy.textContent], [false, 'true', 'reprice', 'Pricing…']);
  busy.listeners.click[0]();
  assert.equal(clicks, 0);
  const idle = pricingButton({ key: 'reprice', busy: false, onclick: go }, 'Reprice in the store');
  assert.equal(await idle.listeners.click[0](), 'priced', 'the click hands back what pricing returns, so it can be awaited');
  assert.equal(pricingButton({ key: 'x', busy: false, disabled: true, onclick: go }, 'Price it').disabled, true, 'off when there’s nothing to price yet');
});
