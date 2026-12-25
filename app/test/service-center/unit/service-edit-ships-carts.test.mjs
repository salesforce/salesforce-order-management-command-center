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
// Edit's new ship-tos' carts (service/ship-checkout.js askShip): a B2C Commerce basket is one per customer, so the panel has
// one cart in the store at a time, never pays or places, and leaves none behind, whatever is pressed or closed while one is
// out. On the sample org, as service-edit-ships.test.mjs describes it; what the files share is edit-ships-kit.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CO, drawn, settle, done, editB2C, hoodie, methodId } from "../../support/edit-ships-kit.mjs";
import { until, idle } from "../../support/store-asks.mjs";

const { S } = await import("../../../public/service-center/ui.js");
const { closePanel, panelRequest, panelMissing } = await import("../../../public/service-center/order.js");
const { addShip } = await import("../../../public/service-center/ship-tos.js");

test('an Agentforce ship-to waits for the pricing click before opening a cart', async () => {
  const { d, p, L, ops, urls } = await editB2C();
  try {
    const ship = addShip(p, d);
    Object.assign(ship.ship, CO);
    ship.move[L.id] = '1';
    p.agentPricingPending = true;
    await settle();
    assert.deepEqual(ops, []);
    assert.ok(urls.some((url) => url.startsWith(`/api/cs/delivery/${d.order.Id}?`)));

    const price = drawn().find((element) => element.tagName === 'BUTTON' && element.textContent.trim() === 'Check prices in the store');
    assert.ok(price);
    price.listeners.click[0]();
    await settle();
    assert.equal(ops.filter((entry) => entry.op === 'cart.build').length, 1);
    assert.equal(p.agentPricingPending, false);
  } finally {
    done();
    await idle(p);
  }
});

test('the edit never pays or places, and leaves no cart', async () => {
  const { d, p, L, ops, built, demo } = await editB2C(), s = addShip(p, d);
  Object.assign(s.ship, CO);
  s.move[L.id] = '1';
  await hoodie(p, d, 'g1');
  await settle();
  s.ship.postalCode = '80203';
  await settle();
  assert.equal(panelMissing(p, d, panelRequest(p, d)), null);
  closePanel();
  await idle(p);
  assert.ok(built.length >= 2, 'one cart for each address asked');
  assert.ok(!ops.some((b) => /^checkout\.(pay|place)$/.test(b.op)), 'nothing is paid or placed');
  for (const id of built) await assert.rejects(demo.route(`/api/cs/cart/${id}`), (e) => e.code === 404);
  S.order = null;
});

// A B2C Commerce basket is one per customer, so the panel has one cart in the store at a time: Reprice in store waits for the
// ship-to's checkout that's out (one ask at a time, each answered once its cart is deleted) before it prices, and deletes its
// price cart once read, before the order's own ship-to gets a cart of its own.
test('Reprice’s cart and a new ship-to’s are never out at once, and both are deleted', async () => {
  const { d, p, L, ops, open, overlaps } = await editB2C({ slow: { 'checkout.start': 300 } }), s = addShip(p, d);
  const button = (text) => drawn().find((e) => e.tagName === 'BUTTON' && e.textContent.trim() === text);
  Object.assign(s.ship, CO);
  s.move[L.id] = '1';
  await hoodie(p, d, 'g1');
  drawn();
  await until(() => ops.some((b) => b.op === 'checkout.start'), 'the ship-to’s checkout');
  assert.equal(p.checkouts.g1.busy, true, 'the ship-to’s checkout is out');
  button('Reprice through cart').listeners.click[0]();
  await settle(); await settle();
  assert.deepEqual(overlaps, [], `one cart at a time: ${ops.map((b) => b.op).join(', ')}`);
  assert.ok(ops.some((b) => b.op === 'reprice.start' || b.op === 'cart.update'), 'the order was priced in the store');
  assert.ok(p.cart.prices && p.cart.gone, 'its price cart was read, then deleted');
  assert.ok(drawn().some((element) => element.classList.contains('note')
    && element.textContent.includes(`Store prices from cart ${p.cart.id}`)
    && element.textContent.includes('The store’s carts are deleted as soon as they’re read.')));
  assert.equal(p.checkouts.g1.busy, undefined, 'and the ship-to asked again');
  assert.equal(panelRequest(p, d).newGroups[0].methodId, methodId(d, 'Ground'));
  closePanel();
  await idle(p);
  assert.deepEqual([...open], [], 'no cart is left');
  S.order = null;
});

test('Keep prices lets go of a checkout that’s out, and the ship-to is asked again', async () => {
  const { d, p, ops, built, demo } = await editB2C({ slow: { 'checkout.start': 300 } }), s = addShip(p, d);
  Object.assign(s.ship, CO);
  await hoodie(p, d, 'g1');
  drawn();
  await until(() => ops.some((b) => b.op === 'checkout.start'), 'the ship-to’s checkout');
  assert.equal(p.checkouts.g1.busy, true);
  drawn().find((e) => e.tagName === 'BUTTON' && e.textContent.trim() === 'Keep prices').listeners.click[0]();
  await settle(); await idle(p); drawn();
  assert.equal(built.length, 2, 'a new cart for the same ship-to');
  assert.equal(p.checkouts.g1.busy, undefined);
  assert.equal(panelMissing(p, d, panelRequest(p, d)), null);
  for (const id of built) await assert.rejects(demo.route(`/api/cs/cart/${id}`), (e) => e.code === 404);
  done();
});

test('Reprice stops for a panel closed while the ship-tos’ carts go', async () => {
  const { d, p, ops } = await editB2C(), s = addShip(p, d);
  const button = (text) => drawn().find((e) => e.tagName === 'BUTTON' && e.textContent.trim() === text);
  Object.assign(s.ship, CO);
  await hoodie(p, d, 'g1');
  await settle();
  button('Reprice through cart').listeners.click[0]();
  closePanel();
  await idle(p);
  assert.ok(!ops.some((b) => b.op === 'reprice.start' || b.op === 'cart.update'), `nothing priced for a closed panel: ${ops.map((b) => b.op).join(', ')}`);
  assert.equal(ops.filter((b) => b.op === 'cart.build').length, 1, 'only the ship-to’s cart, which was deleted');
  S.order = null;
});
