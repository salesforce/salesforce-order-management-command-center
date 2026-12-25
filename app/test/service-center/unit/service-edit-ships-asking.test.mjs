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
// Edit's new ship-tos (service/ship-tos.js askShips): when the store is asked about one, and what its answer does to Preview,
// the card and Agentforce's context. The store is asked a moment after the changes stop (ship-checkout.js askLater, SHIP_WAIT); an
// answer for the ship-to as it was is never used, and one that failed or needs API access says so in one place. On the
// sample org, as service-edit-ships.test.mjs describes it; what the files share is edit-ships-kit.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CO, OR, ON, wait, drawn, settle, done, editB2C, hoodie, methodId, cardsOf, card1, labelled, buttonIn, choose, focusOf, denver } from "../../support/edit-ships-kit.mjs";
import { slow, until, idle } from "../../support/store-asks.mjs";

const { panelRequest, panelMissing } = await import("../../../public/service-center/order.js");
const { addShip, shipKey, shipStates } = await import("../../../public/service-center/ship-tos.js");
const { SHIP_WAIT } = await import("../../../public/service-center/ship-checkout.js");

test('a store that doesn’t deliver keeps Preview off with its own words', async () => {
  const { d, p } = await editB2C(), s = addShip(p, d);
  Object.assign(s.ship, ON);
  await hoodie(p, d, 'g1');
  await settle();
  assert.match(panelMissing(p, d, panelRequest(p, d)), /This store doesn’t deliver outside the United States\./);
  Object.assign(s.ship, CO);
  drawn();
  assert.equal(panelMissing(p, d, panelRequest(p, d)), 'New ship-to 1 was priced before this change: asking the store again.');
  await settle();
  assert.equal(panelMissing(p, d, panelRequest(p, d)), null, 'fixed, the store is asked again and Preview is back on');
  done();
});

// At the page's own wait: the store is asked SHIP_WAIT after the last change, and not before.
test('a new ship-to is asked about SHIP_WAIT after the last change, and not before', () => slow(async () => {
  const { d, p, ops } = await editB2C(), s = addShip(p, d), builds = () => ops.filter((b) => b.op === 'cart.build').length;
  Object.assign(s.ship, CO);
  await hoodie(p, d, 'g1');
  drawn();
  await wait(SHIP_WAIT / 2);
  assert.equal(builds(), 0, 'not yet');
  s.ship.postalCode = '80203';
  drawn();
  await wait(SHIP_WAIT * 3 / 4);
  assert.equal(builds(), 0, 'a change starts the wait again');
  await idle(p);
  assert.equal(builds(), 1, 'then once, for the address as it is now');
  assert.equal(ops.find((b) => b.op === 'checkout.update' && b.address).address.postalCode, '80203');
  done();
}));

test('an answer for an old address is never used', async () => {
  // Changed before the store is asked, at the page's own wait: only the address as it is now is asked.
  let { d, p } = await editB2C(), s = addShip(p, d), a;
  await slow(async () => {
    Object.assign(s.ship, CO);
    a = await hoodie(p, d, 'g1');
    drawn();
    await wait(SHIP_WAIT / 2);
    Object.assign(s.ship, OR);
    await settle();
  });
  assert.equal(p.checkouts.g1.key, shipKey(OR, [{ productId: a.productId, quantity: 1 }]));
  assert.equal(panelRequest(p, d).add.find((x) => x.productId === a.productId).tax, undefined, 'Oregon’s: no tax');
  done();

  // Changed while its checkout is out: that answer is dropped, its cart deleted, and the store asked again.
  const run = await editB2C({ slow: { 'checkout.start': 300 } });
  ({ d, p } = run); s = addShip(p, d);
  Object.assign(s.ship, CO);
  a = await hoodie(p, d, 'g1');
  drawn();
  await until(() => run.ops.some((b) => b.op === 'checkout.start'), 'Denver’s checkout');
  assert.equal(p.checkouts.g1.busy, true, 'Denver is being asked');
  Object.assign(s.ship, OR);
  drawn();
  assert.equal(panelMissing(p, d, panelRequest(p, d)), 'New ship-to 1 was priced before this change: asking the store again.');
  await idle(p);
  drawn();
  assert.equal(p.checkouts.g1.key, shipKey(OR, [{ productId: a.productId, quantity: 1 }]));
  assert.equal(panelRequest(p, d).add.find((x) => x.productId === a.productId).tax, undefined, 'never Denver’s tax');
  assert.deepEqual(run.ops.filter((b) => b.op === 'checkout.update' && b.address).map((b) => b.address.city), ['Portland'], 'Denver’s checkout stopped before its address went');
  assert.equal(run.built.length, 2);
  for (const id of run.built) await assert.rejects(run.demo.route(`/api/cs/cart/${id}`), (e) => e.code === 404);
  done();
});

// The store is asked again at a paid method only while it can't yet say how a charge is taxed: once it was asked at that
// method (it may not take it), or once it had a charge to tax and taxed none (it doesn't tax shipping), Preview comes back.
test('a store that won’t take the paid method, or doesn’t tax shipping, doesn’t keep Preview off', async () => {
  const builds = (ops) => ops.filter((b) => b.op === 'cart.build').length;
  // It keeps its own pick, Ground, whatever method is sent.
  let run = await editB2C({ body: (b) => (b.op === 'checkout.update' && b.deliveryMethodId ? { ...b, deliveryMethodId: undefined } : b) });
  let { d, p } = run, s = addShip(p, d);
  Object.assign(s.ship, CO);
  await hoodie(p, d, 'g1');
  await settle();
  s.methodId = methodId(d, '2-Day Express');
  await settle();
  assert.equal(p.checkouts.g1.selected, methodId(d, 'Ground'), 'the store kept Ground');
  assert.equal(panelMissing(p, d, panelRequest(p, d)), null);
  await settle();
  assert.equal(builds(run.ops), 2, 'asked at 2-Day Express once, not again');
  done();

  // It taxes the products and never the shipping charge.
  const untaxed = (url, r) => (url.startsWith('/api/cs/cart/') && r?.breakdown ? { ...r, breakdown: { ...r.breakdown, shipping: r.breakdown.shipping.map((x) => ({ ...x, tax: [] })) } } : r);
  run = await editB2C({ reply: untaxed });
  ({ d, p } = run); s = addShip(p, d);
  Object.assign(s.ship, CO);
  await hoodie(p, d, 'g1');
  await settle();
  s.methodId = methodId(d, '2-Day Express');
  await settle();
  assert.equal(panelMissing(p, d, panelRequest(p, d)), null);
  s.methodId = methodId(d, 'Overnight');
  assert.equal(panelMissing(p, d, panelRequest(p, d)), null, 'another paid method: nothing more to ask');
  await settle();
  assert.equal(builds(run.ops), 2);
  assert.equal(panelRequest(p, d).add.find((x) => x.kind === 'charge').tax, undefined, 'its charge goes untaxed, as the store said');
  done();
});

// A checkout that failed stays failed while nothing changes (askShips asks only when the ship-to does): its card has a way
// to ask again.
test('a failed checkout can be asked again from its card', async () => {
  const { d, p, ops, overlaps } = await editB2C({ fail: { 'checkout.start': 1 } }), s = addShip(p, d);
  Object.assign(s.ship, CO);
  await hoodie(p, d, 'g1');
  await settle();
  const starts = () => ops.filter((b) => b.op === 'checkout.start').length;
  assert.equal(starts(), 1);
  assert.ok(card1().all().some((e) => e.classList.contains('err') && e.textContent.includes('The store’s checkout for New ship-to 1 failed: The store is busy')), card1().textContent);
  await settle();
  assert.equal(starts(), 1, 'nothing changed, so nothing is asked by itself');
  assert.equal(focusOf(() => buttonIn(card1(), 'Ask again').listeners.click[0]()), 'nsa:g1', 'focus goes to the store’s answer');
  assert.equal(p.checkouts.g1, undefined);
  assert.ok(card1().textContent.includes('Asking the store about New ship-to 1…'));
  await settle();
  assert.equal(starts(), 2);
  assert.ok(labelled(card1(), 'SELECT', 'Delivery method for New ship-to 1'));
  assert.equal(panelMissing(p, d, panelRequest(p, d)), null);
  assert.deepEqual(overlaps, [], 'the failed checkout’s cart was deleted before the next was made');
  done();
});

// The card, Preview and Agentforce read one reason per ship-to (ship-tos.js shipReason), so they never say different things.
test('an answer that needed API access hands off with one way to try again, and only while it’s the ship-to’s reason', async () => {
  const { d, p } = await denver(), s = p.f.newShips[0];
  p.checkouts.g1 = { key: p.checkouts.g1.key, authorize: true, error: 'Allow OM Service Console’s API access.' };
  let card = card1();
  assert.ok(card.all().some((e) => e.tagName === 'A' && e.textContent === 'Allow access'), card.textContent);
  const check = buttonIn(card, 'Check again');
  assert.equal(check?.dataset.key, 'nsc:g1', 'keyed in this card');
  assert.equal(buttonIn(card, 'Ask again'), undefined, 'one way to try again: the hand-off’s');
  assert.equal(shipStates(p, d)[0].store, 'failed');
  // Check again asks the store again as well, once access is checked.
  assert.equal(focusOf(() => { for (const f of check.listeners.click) f(); }), 'nsa:g1');
  assert.equal(p.checkouts.g1, undefined);
  await settle();
  assert.equal(panelMissing(p, d, panelRequest(p, d)), null);

  // An address emptied after one says what it needs, as Preview does, with no hand-off.
  p.checkouts.g1 = { ...p.checkouts.g1, authorize: true };
  s.ship.street = '';
  card = card1();
  assert.equal(panelMissing(p, d, panelRequest(p, d)), 'New ship-to 1 needs a name, street, city, postal code and country.');
  assert.ok(card.textContent.includes('New ship-to 1 needs a name, street, city, postal code and country.'));
  assert.ok(!card.textContent.includes('Allow access'), card.textContent);
  done();
});

// Another method picked since the store answered is asked about again: the card says so, and so does Agentforce's context, even
// when the ship-to isn't the first reason Preview is off.
test('another method picked is “asking again” in its card and for Agentforce, whatever card comes first', async () => {
  // The first new ship-to needs an address; the second is priced at Ground, which ships free there.
  const { d, p } = await editB2C();
  addShip(p, d);
  Object.assign(addShip(p, d).ship, CO);
  await hoodie(p, d, 'g2');
  await settle();
  choose(labelled(cardsOf(drawn())[1], 'SELECT', 'Delivery method for New ship-to 2'), methodId(d, '2-Day Express'));
  const card = cardsOf(drawn())[1];
  assert.equal(panelMissing(p, d, panelRequest(p, d)), 'New ship-to 1 needs a name, street, city, postal code and country.');
  assert.ok(card.textContent.includes('New ship-to 2 was priced before this change: asking the store again.'), card.textContent);
  assert.ok(labelled(card, 'SELECT', 'Delivery method for New ship-to 2'), 'its method stays to pick from');
  assert.deepEqual(shipStates(p, d).map((x) => [x.ref, x.store]), [['g1', 'none'], ['g2', 'asking']], 'never “priced” while Preview says it’s asking again');
  done();
});

// Not asked yet is asking too, for Agentforce as for Preview and the card, and so is a ship-to priced before its last change: the
// store is asked again by itself a moment after it.
test('a ship-to waiting for the store, or priced before its last change, is “asking” for Agentforce', async () => {
  const { d, p } = await editB2C(), s = addShip(p, d);
  Object.assign(s.ship, CO);
  await hoodie(p, d, 'g1');
  drawn();
  assert.equal(panelMissing(p, d, panelRequest(p, d)), 'Asking the store about New ship-to 1…');
  assert.deepEqual(shipStates(p, d).map((x) => x.store), ['asking'], 'waiting to be asked');
  await settle();
  assert.deepEqual(shipStates(p, d).map((x) => x.store), ['priced']);
  s.ship.postalCode = '80203';
  assert.equal(panelMissing(p, d, panelRequest(p, d)), 'New ship-to 1 was priced before this change: asking the store again.');
  assert.deepEqual(shipStates(p, d).map((x) => x.store), ['asking'], 'priced before the change');
  done();
});
