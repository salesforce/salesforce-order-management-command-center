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
// Edit's new ship-tos (service/ship-tos.js): each is a new delivery group with what moves there from the order's lines and
// the products added to it, priced through the store's checkout for its address (service/ship-checkout.js) whatever the
// pricing mode: its delivery method and fee (a charge on the method's own product), and the store's tax on each new line.
// Preview stays off while the store hasn't answered for the ship-to as it is now, or can't deliver there. On the sample org
// (service/demo.js), whose store taxes Colorado at two rates and ships Ground free there, taxes nothing in Oregon, and doesn't
// deliver outside the United States. Every action is recorded as it goes through hooks.j.
// This file is what a new ship-to sends and what goes into it. When the store is asked is in service-edit-ships-asking, one
// cart at a time in …-carts, the cards in …-cards and when their items arrive in …-arrivals; what they share is
// edit-ships-kit.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from "../../support/source-view.mjs";
import { DENVER_RATES, CO, OR, r2, drawn, settle, done, sum, editB2C, search, hoodie, goodwill, methodId, adjustPolicy, card1, labelled, type, choose, chargeRow } from "../../support/edit-ships-kit.mjs";
import { idle } from "../../support/store-asks.mjs";

const { panelRequest, panelMissing } = await import("../../../public/service-center/order.js");
const { addProduct } = await import("../../../public/service-center/change.js");
const { addShip, removeShip, SHIP_MAX } = await import("../../../public/service-center/ship-tos.js");
const { taxAt, moveShare, lineRate } = await import("../../../public/service-center/edit-tax.js");
const { policyCheck } = await import("../../../public/shared/data/om-rules.js");
const { createActions, permitted } = await import("../../../public/service-center/actions/om-actions.js");
const { relayChecked } = await import("../../support/apex-source.mjs");

test('a new ship-to with a product goes as a new delivery group, at the store’s method and its tax', async () => {
  const { d, p } = await editB2C(), s = addShip(p, d);
  assert.equal(s.ref, 'g1');
  assert.deepEqual(s.ship, { name: d.groups[0].name, street: '', city: '', state: '', postalCode: '', country: d.groups[0].country }, 'the name and country of the order’s ship-to');
  Object.assign(s.ship, CO);
  const a = await hoodie(p, d, 'g1');
  assert.equal(a.ship, 'g1');
  assert.equal(a.groupId ?? null, null, 'no delivery group of the order’s');
  await settle();
  const b = panelRequest(p, d), line = b.add.find((x) => x.newGroup === 'g1' && x.kind !== 'charge');
  assert.deepEqual(b.newGroups, [{ ref: 'g1', methodId: methodId(d, 'Ground'), address: CO }], 'the store’s own pick: Ground');
  assert.deepEqual([line.productId, line.quantity, line.unitPrice, line.groupId], [a.productId, 1, a.unitPrice, undefined], 'at the price it was added at');
  assert.deepEqual(line.tax, taxAt(DENVER_RATES, line.lineAmount, 'Sales tax'), 'the store’s two rates, named as the order’s tax lines are');
  assert.ok(!b.add.some((x) => x.kind === 'charge'), 'Ground ships free in Colorado: no charge');
  assert.equal(panelMissing(p, d, b), null);
  done();
});

test('the chosen method’s fee is its charge, with the store’s tax on it', async () => {
  const { d, p } = await editB2C(), s = addShip(p, d);
  Object.assign(s.ship, CO);
  await hoodie(p, d, 'g1');
  await settle();
  // Ground ships free there, so the checkout had no charge to tax: picking a method with a fee asks the store again, at it.
  s.methodId = methodId(d, '2-Day Express');
  assert.equal(panelMissing(p, d, panelRequest(p, d)), 'New ship-to 1 was priced before this change: asking the store again.');
  await settle();
  let b = panelRequest(p, d), charge = b.add.find((x) => x.kind === 'charge');
  const m = d.deliveryMethods.find((x) => x.id === s.methodId);
  assert.equal(b.newGroups[0].methodId, s.methodId);
  assert.deepEqual({ ...charge, tax: undefined }, { kind: 'charge', productId: m.productId, name: m.productName, newGroup: 'g1', quantity: 1, unitPrice: 14.99, listPrice: 14.99, lineAmount: 14.99, tax: undefined },
    'on the method’s own charge product');
  assert.deepEqual(charge.tax, [{ name: 'Sales tax', rate: 2.9, amount: 0.43 }, { name: 'Sales tax', rate: 4.81, amount: 0.72 }]);
  assert.equal(panelMissing(p, d, b), null);
  // Once the store has taxed a charge there, another method with a fee sends nothing more: its fee is the checkout's.
  s.methodId = methodId(d, 'Overnight');
  b = panelRequest(p, d);
  assert.equal(panelMissing(p, d, b), null);
  assert.deepEqual([b.add.find((x) => x.kind === 'charge').unitPrice, b.add.find((x) => x.kind === 'charge').tax], [29.99, taxAt(DENVER_RATES, 29.99, 'Sales tax')]);
  s.methodId = methodId(d, '2-Day Express');

  s.disc = '5';
  b = panelRequest(p, d); charge = b.add.find((x) => x.kind === 'charge');
  assert.deepEqual(charge.adjustments, [{ name: 'Discount', amount: 5 }], 'a discount on delivery, not a lower fee');
  assert.deepEqual(charge.tax, taxAt(DENVER_RATES, 9.99, 'Sales tax'), 'its tax on what’s left');
  const v = policyCheck('edit', adjustPolicy(d, 4), b);
  assert.ok(v.breach && v.block, 'the discount counts toward the policy');
  s.disc = '20';
  assert.equal(panelMissing(p, d, panelRequest(p, d)), 'The discount on New ship-to 1’s delivery is more than its fee.');
  done();
});

test('moving an item takes it off its line, with its share of the line’s discounts', async () => {
  const { d, p, L } = await editB2C({ before: goodwill });
  assert.equal(L.adjustments.length, 1, 'the line has a discount');
  const s = addShip(p, d);
  Object.assign(s.ship, CO);
  s.move[L.id] = '1';
  await settle();
  const b = panelRequest(p, d), share = moveShare(L, L.qty, 1);
  assert.equal(b.lines.find((x) => x.id === L.id).quantity, L.qty - 1, 'one fewer on the line');
  for (const [id, amount] of Object.entries(share.off)) assert.deepEqual(b.adjustments.find((x) => x.id === id), { id, amount }, 'each discount keeps what’s left of it');
  const a = b.add.find((x) => x.newGroup === 'g1');
  assert.deepEqual([a.productId, a.quantity, a.unitPrice, a.adjustments], [L.productId, 1, L.unitPrice, share.moved]);
  assert.deepEqual(a.tax, taxAt(DENVER_RATES, r2(L.unitPrice - sum(share.moved)), 'Sales tax'), 'Denver’s rates on what’s left after its share');
  assert.equal(policyCheck('edit', adjustPolicy(d, 0.01), b).breach, null, 'a discount that moves takes nothing more off');
  assert.equal(panelMissing(p, d, b), null);
  done();
});

test('two new ship-tos are g1 and g2, and a line can’t be moved to them for more than it has', async () => {
  const { d, p, L } = await editB2C();
  p.f.qty[L.id] = '3';
  const one = addShip(p, d), two = addShip(p, d);
  assert.deepEqual([one.ref, two.ref], ['g1', 'g2']);
  Object.assign(one.ship, CO); Object.assign(two.ship, OR);
  one.move[L.id] = '2'; two.move[L.id] = '2';
  await settle();
  const b = panelRequest(p, d);
  assert.deepEqual(b.newGroups.map((g) => g.ref), ['g1', 'g2']);
  assert.equal(panelMissing(p, d, b), `Only 3 of ${L.name} are on the order to send.`);
  two.move[L.id] = '1';
  await settle();
  assert.equal(panelMissing(p, d, panelRequest(p, d)), null);
  for (let i = 2; i < SHIP_MAX; i++) assert.ok(addShip(p, d));
  assert.equal(addShip(p, d), null, `at most ${SHIP_MAX}`);
  done();
});

test('the store gives no tax in Oregon', async () => {
  const { d, p, L } = await editB2C(), s = addShip(p, d);
  Object.assign(s.ship, OR);
  s.move[L.id] = '1';
  const a = await hoodie(p, d, 'g1');
  await settle();
  const b = panelRequest(p, d), moved = b.add.find((x) => x.productId === L.productId && x.newGroup === 'g1'), added = b.add.find((x) => x.productId === a.productId);
  const rate = lineRate(L);
  assert.ok(rate > 0);
  assert.deepEqual(moved.tax, { name: 'Sales tax', rate, amount: r2(L.unitPrice * rate / 100) }, 'what moves keeps its own line’s rate');
  assert.equal(added.tax, undefined, 'the added product gets none');
  assert.equal(added.newGroup, 'g1');
  assert.equal(panelMissing(p, d, b), null);
  done();
});

// The plan's "Untaxed checkout for a new ship-to": moved items keep their line's rate; added products and the charge get none,
// with "type the tax" under their tax while the order has tax on its lines.
test('where the store gives no tax, what’s added there and its delivery ask for the tax to be typed, and the card says so', async () => {
  const { d, p, L } = await editB2C(), s = addShip(p, d);
  Object.assign(s.ship, OR);
  s.move[L.id] = '1';
  const a = await hoodie(p, d, 'g1');
  await settle();
  const TYPE = 'The store gave no tax here: type it if there is one.';
  const cellOf = (label) => { const card = card1(), input = labelled(card, 'INPUT', label); return card.all().find((e) => e.tagName === 'TD' && e.all().includes(input)); };
  assert.ok(card1().textContent.includes('The store gave no tax for this address: moved items keep their own rate, and products added here and the delivery get none unless you type it.'), card1().textContent);
  assert.ok(cellOf(`Tax on ${a.name}`).textContent.includes(TYPE), 'the added product');
  assert.ok(cellOf('Tax on Ground').textContent.includes(TYPE), 'the delivery charge');
  assert.ok(!cellOf(`Tax on ${L.name}`).textContent.includes(TYPE), 'what moves has its own line’s rate');
  // Typed, it goes with them, and the prompt goes.
  type(labelled(card1(), 'INPUT', `Tax on ${a.name}`), '1.10');
  type(labelled(card1(), 'INPUT', 'Tax on Ground'), '0.50');
  const b = panelRequest(p, d);
  assert.deepEqual(b.add.find((x) => x.productId === a.productId && x.newGroup === 'g1').tax, { name: 'Sales tax', amount: 1.1 });
  assert.deepEqual(b.add.find((x) => x.kind === 'charge').tax, { name: 'Sales tax', amount: 0.5 });
  assert.ok(!cellOf(`Tax on ${a.name}`).textContent.includes(TYPE) && !cellOf('Tax on Ground').textContent.includes(TYPE));
  done();
  // An order with no tax on its lines asks for none.
  const run = await editB2C({ tweak: (x) => { for (const l of [...x.lines, ...x.charges]) l.taxLines = []; } }), s2 = addShip(run.p, run.d);
  Object.assign(s2.ship, OR);
  const a2 = await hoodie(run.p, run.d, 'g1');
  await settle();
  assert.ok(chargeRow(card1()), 'Ground has a fee in Oregon');
  assert.ok(!card1().textContent.includes(TYPE), card1().textContent);
  assert.ok(labelled(card1(), 'INPUT', `Tax on ${a2.name}`));
  done();
});

test('Remove puts what moved back', async () => {
  const { d, p, L } = await editB2C(), s = addShip(p, d);
  Object.assign(s.ship, CO);
  s.move[L.id] = '1';
  await hoodie(p, d, 'g1');
  p.f.x.storeNew['move:g1:' + L.id] = '1';
  await settle();
  assert.ok(panelRequest(p, d).newGroups);
  removeShip(p, d, 'g1');
  const b = panelRequest(p, d);
  assert.equal(b.newGroups, undefined);
  assert.ok(!b.lines.some((x) => x.id === L.id), 'the line keeps its quantity');
  assert.deepEqual([b.add, p.f.add, p.f.newShips], [[], [], []], 'the products added to it are gone');
  assert.deepEqual(p.f.x.storeNew, {}, 'and what was typed for it');
  assert.equal(p.checkouts.g1, undefined, 'and its checkout');
  done();
});

test('a product already added to one ship-to isn’t added to another', async () => {
  const { d, p } = await editB2C();
  Object.assign(addShip(p, d).ship, CO);
  const a = await hoodie(p, d, 'g1');
  addProduct(p.f.presults?.find((x) => x.name === 'Sun hoodie') || { productId: a.productId, name: a.name, price: a.unitPrice }, d.groups[0].id);
  assert.equal(p.error, `${a.name} is already added to New ship-to 1: change its quantity there.`);
  assert.equal(p.f.add.length, 1);
  done();
});

// The Discounts field shows what a move leaves of a discount; typing that same amount is no change, so the moved item keeps
// its share. Another amount is the agent's, and then nothing of the line's discounts moves.
test('typing the discount that’s shown keeps the moved item’s share', async () => {
  const { d, p, L } = await editB2C({ before: goodwill }), s = addShip(p, d), share = moveShare(L, L.qty, 1);
  const type = (input, v) => input.listeners.input[0]({ target: { value: v } });
  const field = () => drawn().find((e) => e.tagName === 'INPUT' && e.getAttribute('aria-label') === `Discount on ${L.name}`);
  Object.assign(s.ship, CO);
  s.move[L.id] = '1';
  await settle();
  const shown = field().value, moved = () => panelRequest(p, d).add.find((x) => x.newGroup === 'g1').adjustments;
  assert.equal(Number(shown), share.off[L.adjustments[0].id], 'the field shows what’s left of it');
  type(field(), shown);
  assert.deepEqual(moved(), share.moved, 'the same amount typed again: its share still moves');
  assert.deepEqual(panelRequest(p, d).adjustments, [{ id: L.adjustments[0].id, amount: Number(shown) }]);
  type(field(), '1.5');
  assert.equal(moved(), undefined, 'another amount stays on the line, and nothing moves with it');
  assert.deepEqual(panelRequest(p, d).adjustments, [{ id: L.adjustments[0].id, amount: 1.5 }]);
  done();
});

test('the gate and the relay take it, and the sample org keeps the charge’s discount', async () => {
  const { d, p, L, act, demo } = await editB2C({ before: goodwill }), s = addShip(p, d);
  Object.assign(s.ship, CO);
  s.move[L.id] = '1';
  await hoodie(p, d, 'g1');
  await settle();
  s.methodId = methodId(d, '2-Day Express'); s.disc = '2';
  await settle();
  const b = panelRequest(p, d), calls = [];
  assert.equal(panelMissing(p, d, b), null);
  const send = async (method, path, body) => { assert.ok(permitted(method, path, body)); calls.push(body); return { status: 200, body: { changeBalances: { grandTotalAmount: 1 } } }; };
  await createActions({ send: relayChecked(send), version: '68.0' }).run(b);
  const sent = calls[0], items = sent.orderItemSummaries;
  assert.deepEqual(sent.orderDeliveryGroupSummaries.map((g) => [g.changeType, g.orderDeliveryGroupSummary.DeliverToCity, g.orderDeliveryGroupSummary.OrderDeliveryMethodId]), [['New', 'Denver', s.methodId]]);
  assert.deepEqual(items.filter((i) => i.changeType === 'New').map((i) => [i.orderItemSummary.TypeCode, i.orderItemSummary.OrderDeliveryGroupSummaryId]),
    [['Product', '@{grp1}'], ['Product', '@{grp1}'], ['Charge', '@{grp1}']]);
  const taxes = sent.orderItemTaxLineItemSummaries.filter((x) => x.changeType === 'New').map((x) => x.orderItemTaxLineItemSummary);
  assert.equal(taxes.length, 6, 'two tax lines on each new line');
  assert.ok(sent.orderItemAdjustmentLineSummaries.some((x) => x.changeType === 'New' && x.orderItemAdjustmentLineSummary.Amount === -2 && x.orderItemAdjustmentLineSummary.Name === 'Discount'));

  // The sample org takes it through to submit: the new ship-to's charge keeps its discount and its tax.
  const pv = await act(b);
  assert.ok(pv.preview);
  await act({ ...b, op: 'change.submit', confirm: true });
  const after = await demo.route(`/api/cs/order/${d.order.Id}`), g = after.groups.find((x) => x.city === 'Denver');
  assert.ok(g, 'the new delivery group');
  const c = after.charges.find((x) => x.groupId === g.id);
  assert.deepEqual([c.unitPrice, c.adjusted, c.adjustments.map((x) => x.amount)], [14.99, 12.99, [-2]]);
  assert.equal(r2(c.taxLines.reduce((t, x) => t + x.amount, 0)), sum(taxAt(DENVER_RATES, 12.99, 'Sales tax')));
  assert.equal(after.lines.filter((l) => l.groupId === g.id).length, 2, 'the moved item and the hoodie');
  done();
});

// Another option of an added product makes it another variant: one already added to the same ship-to becomes one line with
// it; one added to another ship-to stays there, and the switch is refused, as adding it again would be.
test('a variant switch never takes an added product to another ship-to', async () => {
  const { d, p } = await editB2C(), s = addShip(p, d), g = d.groups[0];
  Object.assign(s.ship, CO);
  const jacket = async (where) => { p.f.searchIn = where; await search(p, d, 'down jacket'); addProduct(p.f.presults.find((x) => /down jacket/i.test(x.parentName || x.name)), where); await idle(p); };
  const sizeOf = (a) => drawn().find((e) => e.tagName === 'SELECT' && e.dataset?.key === `nv:${a.uid}:Size`);
  await jacket(g.id);
  const mine = p.f.add[0];
  choose(sizeOf(mine), 'Medium');
  await idle(p);
  assert.equal(mine.values.Size, 'Medium');
  await jacket('g1');
  const there = p.f.add.find((a) => a.ship === 'g1');
  assert.equal(there.values.Size, 'Small');
  p.error = null;
  choose(sizeOf(there), 'Medium');
  assert.equal(p.error, `${mine.name} is already added to ${g.name}: change its quantity there.`);
  assert.deepEqual(p.f.add.map((a) => [a.ship ?? null, a.values.Size]), [[null, 'Medium'], ['g1', 'Small']], 'each stays where it was');

  // In the same ship-to, the two become one line.
  p.f.add = p.f.add.filter((a) => a !== mine);
  p.error = null;
  choose(sizeOf(there), 'Medium');
  await idle(p);
  await jacket('g1');
  const other = p.f.add.find((a) => a !== there);
  choose(sizeOf(other), 'Medium');
  assert.equal(p.error, null);
  assert.deepEqual(p.f.add.map((a) => [a.ship, a.values.Size, String(a.quantity)]), [['g1', 'Medium', '2']]);
  done();
});

test('a product for a ship-to that was removed isn’t added anywhere', async () => {
  const { d, p } = await editB2C();
  addShip(p, d);
  removeShip(p, d, 'g1');
  await search(p, d, 'hoodie');
  addProduct(p.f.presults.find((x) => x.name === 'Sun hoodie'), 'g1');
  assert.equal(p.error, 'Sun hoodie wasn’t added: the ship-to it was for was removed.');
  assert.deepEqual(p.f.add, []);
  done();
});

test('the old “Ship elsewhere” styles are gone', () => {
  const html = readFileSync(new URL("../../../public/service-center/index.html", import.meta.url), 'utf8');
  assert.doesNotMatch(html, /\.ex-tog|\.ex-sec|\n\.ex\{/);
});

// What only ship-tos.js uses stays in it, and nothing hands the edit's parts what they don't read.
test('ship-tos.js keeps its own helpers to itself', async () => {
  const mod = await import("../../../public/service-center/ship-tos.js");
  for (const k of ['chargeOf', 'sentTax', 'ASKING']) assert.ok(!(k in mod), k);
  const change = readFileSync(new URL("../../../public/service-center/change.js", import.meta.url), 'utf8');
  assert.doesNotMatch(change, /name, asked,/, 'storeOf gives no `asked`');
  assert.match(change, /extraChanges\(p, o, unitOf, store, \(l\) => state\.get\(l\) \?\? null, \{ off: mo \}\)/, 'extraChanges reads only `off` of the moves');
});
