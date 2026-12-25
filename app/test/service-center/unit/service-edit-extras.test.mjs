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
// Edit's other changes (service/edit-extras.js): taxes and discounts, as the form keeps them, and what goes to a new
// ship-to (service/ship-tos.js), turned into the change order the gate takes (om-actions.js changeInput). The store's answer
// for a new ship-to is set by hand here (service-edit-ships.test.mjs asks the sample store). And more of a product already on
// the order, priced in one cart item with the line (panel-kit.js priceInStore).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initExtras, extraChanges, extraMissing, canAddMoney } from "../../../public/service-center/edit-extras.js";
import { addShip, movedOf, moveOff, shipParts, shipMissing, shipKey, shipProducts } from "../../../public/service-center/ship-tos.js";
import { taxAt } from "../../../public/service-center/edit-tax.js";
import { createActions, permitted } from "../../../public/service-center/actions/om-actions.js";
import { relayChecked } from "../../support/apex-source.mjs";
import { policyCheck } from "../../../public/shared/data/om-rules.js";
import { hooks } from "../../../public/service-center/ui.js";
import { priceInStore, taxSum } from "../../../public/service-center/panel-kit.js";

const id18 = (p, n) => p + String(n).padStart(18 - p.length, '0');
const OS = id18('1Os', 1), L1 = id18('10u', 1), L2 = id18('10u', 2), CH = id18('10u', 9), T1 = id18('0ai', 1), T9 = id18('0ai', 9), A1 = id18('0ah', 1);
const P1 = id18('01t', 1), P2 = id18('01t', 2), G1 = id18('0ag', 1), M1 = id18('2Dm', 1);
const order = () => ({ order: { Id: OS }, store: { id: id18('0ZE', 1), type: 'B2C' }, groups: [{ id: G1, name: 'Avery Chen', country: 'US', methodId: M1 }], deliveryMethods: [{ id: M1, name: 'Ground' }],
  lines: [{ id: L1, name: 'Chai', productId: P1, qty: 3, unitPrice: 12, editable: true, taxLines: [{ id: T1, name: 'Sales tax', rate: 8.25, amount: 2.97 }], adjustments: [{ id: A1, name: 'Promo', amount: -4 }] },
    { id: L2, name: 'Pods', productId: P2, qty: 1, unitPrice: 20, editable: false, taxLines: [], adjustments: [] }],
  charges: [{ id: CH, name: 'Delivery', qty: 1, unitPrice: 5, editable: true, taxLines: [{ id: T9, name: 'Sales tax', rate: 8.25, amount: 0.41 }] }] });
const panel = () => ({ f: { qty: {}, x: initExtras() } });
const qtyOf = (p) => (l) => Number(p.f.qty[l.id] ?? l.qty);
const r2 = (n) => Math.round(n * 100) / 100;
const DENVER = { name: 'Avery Chen', street: '500 Oak St', city: 'Denver', state: 'CO', postalCode: '80202', country: 'US' };
// A new ship-to at Denver, `move` going there.
const shipTo = (p, o, move) => { const s = addShip(p, o); Object.assign(s.ship, DENVER); s.move = move; return s; };
// The store's answer for a new ship-to as it is now (service/ship-checkout.js askShip's), set by hand: untaxed by default.
const answered = (p, o, ref, { rates = { products: {}, charge: [], taxed: false }, methods = [{ id: M1, name: 'Ground', fee: 0 }], selected = M1, errors = [] } = {}) => {
  const s = p.f.newShips.find((x) => x.ref === ref);
  (p.checkouts ||= {})[ref] = { key: shipKey(s.ship, shipProducts(p, o, ref, qtyOf(p))), methods, selected, rates, errors, est: {}, estMissing: {}, estNote: null };
};
const ships = (p, o, unitOf) => shipParts(p, o, { unitOf, qtyOf: qtyOf(p), name: 'Sales tax' });
const moves = (p, o) => ({ off: moveOff(p, o, qtyOf(p)) });

test('changed taxes, discounts and a new ship-to become the change order’s parts, and only what changed goes', () => {
  const o = order(), p = panel(), x = p.f.x;
  x.tax[T1] = '2.97'; x.rate[T1] = ''; // touched but not changed
  x.tax[T9] = '0';
  x.newTax.push({ lineId: L1, name: ' City tax ', rate: '1', amount: '0.36' });
  x.adj[A1] = '6';
  x.newAdj.push({ lineId: L1, name: 'Goodwill', amount: '2.5', note: '' });
  shipTo(p, o, { [L1]: '1', [L2]: '1' });
  answered(p, o, 'g1', { rates: { products: { [P1]: [0.029, 0.0481] }, charge: [], taxed: true } });
  const unitOf = (l) => (l.id === L1 ? 11 : l.unitPrice), c = extraChanges(p, o, unitOf, null, null, moves(p, o));
  assert.deepEqual(c.taxes, [{ id: T9, amount: 0 }], 'the delivery charge’s tax counts; an untouched one doesn’t');
  assert.deepEqual(c.newTaxes, [{ lineId: L1, name: 'City tax', rate: 1, amount: 0.36 }]);
  assert.deepEqual(c.adjustments, [{ id: A1, amount: 6 }], 'an amount off, positive: a discount typed on the line stays on it');
  assert.deepEqual(c.newAdjustments, [{ lineId: L1, name: 'Goodwill', amount: 2.5 }]);
  assert.deepEqual(movedOf(p, o), { [L1]: 1 }, 'a line a warehouse has can’t go elsewhere');
  const sp = ships(p, o, unitOf);
  assert.deepEqual(sp.add, [{ productId: P1, name: 'Chai', newGroup: 'g1', quantity: 1, unitPrice: 11, listPrice: 11, lineAmount: 11, tax: taxAt([0.029, 0.0481], 11, 'Sales tax') }],
    'at the price Edit uses for the line, taxed at its destination’s rates, and none of the typed discount with it');
  assert.equal(sp.newGroups[0].ref, 'g1');
  assert.equal(extraMissing(p, o, qtyOf(p)), null);
  assert.equal(shipMissing(p, o, qtyOf(p)), null);
});

// With prices kept, each changed line's tax follows it (service/edit-tax.js); the store's tax, where it gave one, wins over
// that, and what's typed wins over both.
test('each changed line’s tax follows it; the store’s wins over that, and what’s typed over both', () => {
  const o = order(), p = panel(), x = p.f.x, P3 = id18('01t', 3);
  Object.assign(o.lines[0], { lineAmount: 36, adjusted: 32, taxLines: [{ id: T1, name: 'Sales tax', rate: 8.25, amount: 2.64 }] }); // 8.25% of 32
  Object.assign(o.charges[0], { lineAmount: 5, adjusted: 5 });
  p.f.add = [{ productId: P3, name: 'Mug', quantity: '2', unitPrice: '10', groupId: null }];
  const next = (l) => (l.id === L1 ? { lineAmount: 24 } : l.id === CH ? { lineAmount: 4 } : null);
  let c = extraChanges(p, o, (l) => l.unitPrice, null, next);
  assert.deepEqual(c.taxes, [{ id: T1, amount: 1.65 }, { id: T9, amount: 0.33 }], 'two of Chai, less its $4 off; the charge at $4');
  assert.deepEqual(c.want, { [T1]: 1.65, [T9]: 0.33 });
  assert.deepEqual(c.fresh, [{ key: `new:${P3}`, added: p.f.add[0], name: 'Sales tax', rate: 8.25, store: 1.65, amount: 1.65, how: 'rate' }], 'the added product, at its ship-to’s rate');
  assert.deepEqual(extraChanges(p, o, (l) => l.unitPrice).taxes, [], 'nothing changed, nothing follows');
  const store = { name: 'Sales tax', asked: (l) => (l.id === L1 ? 2 : l.qty), tax: (l) => (l.id === L1 ? 2 : null), added: () => null };
  c = extraChanges(p, o, (l) => l.unitPrice, store, next);
  assert.deepEqual(c.taxes, [{ id: T1, amount: 2 }, { id: T9, amount: 0.33 }], 'the store’s for Chai; the charge, which the store doesn’t price, follows');
  x.tax[T1] = '1'; x.tax[T9] = '0.5'; x.storeNew[`new:${P3}`] = '3';
  c = extraChanges(p, o, (l) => l.unitPrice, store, next);
  assert.deepEqual([c.taxes, c.fresh[0].amount], [[{ id: T1, amount: 1 }, { id: T9, amount: 0.5 }], 3]);
});

// Typed in a line's row (service/edit-view.js): a sum over its tax lines wins over the store's and what follows, and a tax
// line typed on its own wins over the sum.
test('a sum typed over several tax lines is spread by their amounts; a tax line typed on its own wins over it', () => {
  const o = order(), p = panel(), x = p.f.x, T2 = id18('0ai', 2);
  Object.assign(o.lines[0], { lineAmount: 36, adjusted: 32, taxLines: [{ id: T1, name: 'State tax', rate: 6, amount: 1.92 }, { id: T2, name: 'City tax', rate: 2, amount: 0.64 }] });
  const next = (l) => (l.id === L1 ? { lineAmount: 24 } : null), store = { name: 'Sales tax', asked: (l) => (l.id === L1 ? 2 : l.qty), tax: (l) => (l.id === L1 ? 3 : null), added: () => null };
  x.taxSum[L1] = '5.12';
  assert.deepEqual(extraChanges(p, o, (l) => l.unitPrice, store, next).taxes, [{ id: T1, amount: 3.84 }, { id: T2, amount: 1.28 }], 'over the store’s and what follows');
  x.tax[T2] = '1';
  assert.deepEqual(extraChanges(p, o, (l) => l.unitPrice, store, next).taxes, [{ id: T1, amount: 4.12 }, { id: T2, amount: 1 }], 'the rest of the sum on the other');
});

test('a rate typed on its own takes its amount with it, on what its line comes to', () => {
  const o = order(), p = panel(), x = p.f.x;
  Object.assign(o.lines[0], { lineAmount: 36, adjusted: 32, taxLines: [{ id: T1, name: 'Sales tax', rate: 8.25, amount: 2.64 }] });
  x.rate[T1] = '10';
  assert.deepEqual(extraChanges(p, o, (l) => l.unitPrice).taxes, [{ id: T1, amount: 3.2, rate: 10 }], '10% of $32, as it is');
  assert.deepEqual(extraChanges(p, o, (l) => l.unitPrice, null, (l) => (l.id === L1 ? { lineAmount: 24 } : null)).taxes, [{ id: T1, amount: 2, rate: 10 }], '10% of $20, after the edit');
  x.tax[T1] = '1';
  assert.deepEqual(extraChanges(p, o, (l) => l.unitPrice).taxes, [{ id: T1, amount: 1, rate: 10 }], 'a typed amount wins, and goes with the rate');
  x.tax = {}; x.rate[T1] = '8.25';
  assert.deepEqual(extraChanges(p, o, (l) => l.unitPrice).taxes, [], 'its own rate typed again changes nothing');
});

test('what moves where the store gave no tax takes its line’s rate, with its share of the line’s discount', () => {
  const o = order(), p = panel();
  Object.assign(o.lines[0], { lineAmount: 36, adjusted: 32, taxLines: [{ id: T1, name: 'Sales tax', rate: 8.25, amount: 2.64 }] });
  shipTo(p, o, { [L1]: '1', [L2]: '1' });
  answered(p, o, 'g1');
  assert.deepEqual(movedOf(p, o), { [L1]: 1 }, 'a line a warehouse has stays');
  const m = moves(p, o);
  assert.deepEqual(m.off, { [A1]: 2.67 }, 'the Promo keeps two thirds of its $4');
  const c = extraChanges(p, o, (l) => l.unitPrice, null, (l) => (l.id === L1 ? { lineAmount: 24, off: m.off } : null), m);
  assert.deepEqual(c.adjustments, [{ id: A1, amount: 2.67 }], 'sent as the discount’s update');
  assert.deepEqual(c.taxes, [{ id: T1, amount: r2((24 - 2.67) * 0.0825) }], 'what stays follows what’s left of the discount');
  const a = ships(p, o, (l) => l.unitPrice).add[0];
  assert.deepEqual(a.adjustments, [{ name: 'Promo', amount: 1.33 }], 'its share goes with it');
  assert.deepEqual(a.tax, { name: 'Sales tax', rate: 8.25, amount: 0.88 }, '8.25% of $12 less its $1.33');
});

test('what’s missing is said before Preview: names, amounts, a new ship-to', () => {
  const o = order(), p = panel(), x = p.f.x;
  x.newTax.push({ lineId: L1, name: '', rate: '', amount: '1' });
  assert.match(extraMissing(p, o, qtyOf(p)), /tax line needs a name/);
  x.newTax = []; x.newAdj.push({ lineId: L1, name: 'Free', amount: '0', note: '' });
  assert.match(extraMissing(p, o, qtyOf(p)), /above 0/);
  x.newAdj = [];
  const s = addShip(p, o);
  assert.equal(shipMissing(p, o, qtyOf(p)), 'New ship-to 1 needs a name, street, city, postal code and country.');
  Object.assign(s.ship, DENVER);
  assert.equal(shipMissing(p, o, qtyOf(p)), 'Add a product to New ship-to 1, or move items there.');
  s.move[L1] = '4';
  assert.equal(shipMissing(p, o, qtyOf(p)), 'Only 3 of Chai are on the order to send.');
  p.f.qty[L1] = '5';
  assert.equal(shipMissing(p, o, qtyOf(p)), 'Asking the store about New ship-to 1…', 'counted against the quantity asked for');
  answered(p, o, 'g1', { methods: [], selected: null, errors: ['This store doesn’t deliver outside the United States.'] });
  assert.equal(shipMissing(p, o, qtyOf(p)), 'The store doesn’t deliver to New ship-to 1’s address: This store doesn’t deliver outside the United States.');
  answered(p, o, 'g1', { methods: [], selected: null });
  assert.equal(shipMissing(p, o, qtyOf(p)), 'The store offers no delivery method for New ship-to 1’s address.');
  answered(p, o, 'g1');
  p.checkouts.g1 = { key: p.checkouts.g1.key, error: 'The store is down' };
  assert.equal(shipMissing(p, o, qtyOf(p)), 'The store’s checkout for New ship-to 1 failed: The store is down');
  answered(p, o, 'g1');
  s.ship.postalCode = '80203';
  assert.equal(shipMissing(p, o, qtyOf(p)), 'New ship-to 1 was priced before this change: asking the store again.');
  delete o.store;
  assert.equal(shipMissing(p, o, qtyOf(p)), 'New ship-to 1 is priced through the store’s checkout, and this order has no web store.');
});

test('the gate takes what the sections send, in one change order', async () => {
  const o = order(), p = panel(), x = p.f.x, calls = [];
  x.newTax.push({ lineId: CH, name: 'City tax', rate: '', amount: '0.10' });
  x.newAdj.push({ lineId: L1, name: 'Goodwill', amount: '2', note: 'Late' });
  shipTo(p, o, { [L1]: '1' });
  answered(p, o, 'g1');
  const c = extraChanges(p, o, (l) => l.unitPrice, null, null, moves(p, o)), sp = ships(p, o, (l) => l.unitPrice);
  const send = async (method, path, body) => { assert.ok(permitted(method, path, body)); calls.push(body); return { status: 200, body: { changeBalances: { grandTotalAmount: 2 } } }; };
  await createActions({ send: relayChecked(send), version: '68.0' }).run({ op: 'change.preview', orderSummaryId: OS, reason: 'Other',
    lines: [{ id: L1, quantity: 3 - movedOf(p, o)[L1], unitPrice: 12, lineAmount: 24 }], add: sp.add, newGroups: sp.newGroups, newTaxes: c.newTaxes, newAdjustments: c.newAdjustments });
  const b = calls[0];
  assert.deepEqual(b.orderItemSummaries.map((i) => [i.changeType, i.orderItemSummary.Quantity, i.orderItemSummary.OrderDeliveryGroupSummaryId ?? null]), [['Update', 2, null], ['New', 1, '@{grp1}']]);
  assert.deepEqual([b.orderItemTaxLineItemSummaries[0].orderItemTaxLineItemSummary.OrderItemSummaryId, b.orderItemAdjustmentLineSummaries[0].orderItemAdjustmentLineSummary.Amount], [CH, -2]);
});

test('more of a product already on the order shares the line’s cart item, by quantity', async () => {
  hooks.j = async (url, opts) => { const b = opts?.body ? JSON.parse(opts.body) : null;
    return b?.op === 'cart.build' ? { cartId: 'C1', failed: [] } : { items: [{ Id: 'i1', Product2Id: P1, Quantity: 4, ListPrice: 13, UnitAdjustedPrice: 11, TotalPriceAfterAllAdjustments: 44 }] }; };
  const d = { order: { Id: OS, AccountId: id18('001', 1) }, store: { id: id18('0ZE', 1), type: 'B2CE' }, lines: [{ id: L1, productId: P1, qty: 3 }] };
  const r = await priceInStore(d, { add: [{ productId: P1, quantity: 1 }] });
  assert.deepEqual(r.mismatch, []);
  assert.deepEqual([r.prices[L1].amount, r.prices[`new:${P1}`].amount, r.prices[`new:${P1}`].unit], [33, 11, 11]);
});

test('a new ship-to gets its own delivery charge at its method’s fee, on the order’s delivery charge product, and only with a product', async () => {
  const o = order(), p = panel(), CP = id18('01t', 9), calls = [];
  o.charges[0] = { ...o.charges[0], productId: CP, groupId: G1 };
  shipTo(p, o, { [L1]: '1' });
  answered(p, o, 'g1', { methods: [{ id: M1, name: 'Ground', fee: 5.99 }] });
  const c = ships(p, o, (l) => l.unitPrice);
  assert.deepEqual(c.add.at(-1), { kind: 'charge', productId: CP, name: 'Delivery', newGroup: 'g1', quantity: 1, unitPrice: 5.99, listPrice: 5.99, lineAmount: 5.99 }, 'the method has no charge product of its own');
  answered(p, o, 'g1', { methods: [{ id: M1, name: 'Ground', fee: 0 }] });
  assert.ok(!ships(p, o, (l) => l.unitPrice).add.some((a) => a.kind === 'charge'), 'no charge: it ships free');
  const send = async (method, path, body) => { calls.push(body); return { status: 200, body: { changeBalances: { grandTotalAmount: -17.99 } } }; };
  const run = (b) => createActions({ send: relayChecked(send), version: '68.0' }).run({ op: 'change.preview', orderSummaryId: OS, reason: 'Other', ...b });
  await run({ lines: [{ id: L1, quantity: 2, unitPrice: 12 }], add: c.add, newGroups: c.newGroups });
  assert.deepEqual(calls[0].orderItemSummaries.slice(1).map((i) => [i.orderItemSummary.Type, i.orderItemSummary.TypeCode, i.orderItemSummary.OrderDeliveryGroupSummaryId]),
    [['Order Product', 'Product', '@{grp1}'], ['Delivery Charge', 'Charge', '@{grp1}']]);
  const charge = c.add.at(-1), product = c.add[0];
  await assert.rejects(run({ add: [{ ...charge, newGroup: undefined, groupId: G1 }] }), /only with a new ship-to/);
  await assert.rejects(run({ add: [product, { ...charge, quantity: 2 }], newGroups: c.newGroups }), /one line of 1/);
  await assert.rejects(run({ add: [charge], newGroups: c.newGroups }), /at least one product/);
  await assert.rejects(run({ add: [product, charge, charge], newGroups: c.newGroups }), /one delivery charge/);
  await assert.rejects(run({ add: [{ ...product, kind: 'fee' }] }), /product or a delivery charge/);
});

test('a discount on the delivery charge goes in the change order', async () => {
  const o = order(), p = panel(), x = p.f.x, calls = [];
  x.newAdj.push({ lineId: CH, name: 'Goodwill', amount: '1', note: '' });
  const c = extraChanges(p, o, (l) => l.unitPrice);
  assert.deepEqual(c.newAdjustments, [{ lineId: CH, name: 'Goodwill', amount: 1 }]);
  const send = async (method, path, body) => { assert.ok(permitted(method, path, body)); calls.push(body); return { status: 200, body: { changeBalances: { grandTotalAmount: -1 } } }; };
  await createActions({ send: relayChecked(send), version: '68.0' }).run({ op: 'change.preview', orderSummaryId: OS, reason: 'Other', newAdjustments: c.newAdjustments });
  const a = calls[0].orderItemAdjustmentLineSummaries[0];
  assert.deepEqual([a.changeType, a.orderItemAdjustmentLineSummary.Amount, a.orderItemAdjustmentLineSummary.OrderItemSummaryId], ['New', -1, CH]);
});

test('an existing discount on the delivery charge changes by its amount', () => {
  const o = order(), p = panel();
  o.charges[0].adjustments = [{ id: id18('0ah', 5), name: 'Promo', amount: -1 }];
  p.f.x.adj[id18('0ah', 5)] = '2';
  assert.deepEqual(extraChanges(p, o, (l) => l.unitPrice).adjustments, [{ id: id18('0ah', 5), amount: 2 }]);
  assert.equal(extraMissing(Object.assign(p, { f: { ...p.f } }), o, () => 1), null);
});

test('the charge’s tax follows its discount', () => {
  const o = order(), p = panel();
  Object.assign(o.charges[0], { lineAmount: 5, adjusted: 5, taxLines: [{ id: T9, name: 'Sales tax', rate: 8.25, amount: 0.41 }] });
  p.f.x.newAdj.push({ lineId: CH, name: 'Goodwill', amount: '1', note: '' });
  const c = extraChanges(p, o, (l) => l.unitPrice, null, (l) => (l.id === CH ? { lineAmount: 5, off: {}, added: 1 } : null));
  assert.deepEqual(c.taxes, [{ id: T9, amount: 0.33 }], '8.25% of $4');
});

test('a charge the warehouse has takes none', () => {
  const o = order();
  assert.equal(canAddMoney(o, o.charges[0], 'discount'), true);
  assert.equal(canAddMoney(o, { ...o.charges[0], editable: false }, 'discount'), false);
});

test('it counts toward the discount policy', () => {
  const d = { ...order(), policy: { adjust: { kind: 'adjust', name: 'Agents', enforce: 'block', maxAmount: 1 } }, discounted: { total: 0 } };
  const off = (n) => { const p = panel(); p.f.x.newAdj.push({ lineId: CH, name: 'Goodwill', amount: String(n), note: '' }); return extraChanges(p, d, (l) => l.unitPrice); };
  assert.equal(policyCheck('edit', d, off(1)).breach, null, '$1.00 off the charge is within the $1 cap');
  const v = policyCheck('edit', d, off(1.01));
  assert.match(v.breach, /at most \$1\.00/);
  assert.equal(v.block, true);
  // it adds up with what the order already had taken off
  assert.match(policyCheck('edit', { ...d, discounted: { total: 0.5 } }, off(0.6)).breach, /With \$0\.50 already taken off/);
});

test('taxSum reads one tax line or a list', async () => {
  assert.deepEqual([taxSum({ amount: 1 }), taxSum([{ amount: 0.33 }, { amount: 0.55 }]), taxSum(null)], [1, 0.88, 0]);
  const calls = [], prev = async (tax) => { calls.length = 0; const send = async (m, p, body) => { calls.push(body); return { status: 200, body: { changeBalances: { grandTotalAmount: 1 } } }; };
    await createActions({ send: relayChecked(send), version: '68.0' }).run({ op: 'change.preview', orderSummaryId: OS, reason: 'Other', add: [{ productId: P1, name: 'Chai', groupId: G1, quantity: 1, unitPrice: 12, tax }] });
    return calls[0].orderItemTaxLineItemSummaries.reduce((s, x) => s + x.orderItemTaxLineItemSummary.Amount, 0); };
  assert.equal(Math.round((await prev([{ amount: 0.33 }, { amount: 0.55 }])) * 100), Math.round((await prev({ amount: 0.88 })) * 100));
});
