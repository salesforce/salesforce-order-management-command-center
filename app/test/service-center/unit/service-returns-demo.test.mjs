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
// The sample data behind OM Service Console's returns, exchanges and fulfillment panels (?demo=1): each new action previews and
// submits with the requests the panels send, and the order the page reads afterwards shows what changed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDemo } from "../../../public/service-center/demo.js";
import { hooks, r2 } from "../../../public/service-center/ui.js";
import { EXCHANGE_PANELS } from "../../../public/service-center/exchange.js";
import { FULFILLMENT_PANELS } from "../../../public/service-center/fulfillment.js";
import { applyFill } from "../../../public/service-center/agent-fill.js";

const ACC = 'DACC00000000001';
async function setup() {
  const demo = createDemo({ latency: false });
  const act = (b) => demo.route('/api/cs/action', { method: 'POST', body: JSON.stringify(b) });
  const read = (id) => demo.route(`/api/cs/order/${id}`);
  const orders = (await demo.route(`/api/service/customer/${ACC}`)).orders;
  const byStatus = async (s) => read(orders.find((o) => o.Status === s).Id);
  return { demo, act, read, byStatus };
}

test('a shipped order offers returns, a return order and an exchange, and a return refunds it now', async () => {
  const { act, read, byStatus } = await setup();
  const d = await byStatus('Fulfilled'), l = d.lines.find((x) => x.returnable > 0);
  assert.deepEqual([d.can.return, d.can.rma, d.can.exchange, d.can.focreate], [true, true, true, false]);
  const b = { orderSummaryId: d.order.Id, reason: 'Damaged', lines: [{ id: l.id, quantity: 1 }] };
  const p = await act({ op: 'return.preview', ...b });
  assert.ok(p.preview.excess > 0, 'a captured payment is refunded');
  await assert.rejects(act({ op: 'return.submit', ...b }), /confirm/);
  const r = await act({ op: 'return.submit', ...b, confirm: true });
  assert.ok(r.creditMemo.id && r.refund.started);
  assert.equal((await read(d.order.Id)).lines.find((x) => x.id === l.id).returnable, l.returnable - 1);
});

test('a return order holds what it expects until it’s received; receiving refunds what was accepted', async () => {
  const { act, read, byStatus } = await setup();
  const d = await byStatus('Fulfilled'), l = d.lines.find((x) => x.returnable > 0);
  const made = await act({ op: 'rma.submit', orderSummaryId: d.order.Id, reason: 'Defective', changeReason: 'Defective', lines: [{ id: l.id, quantity: 1 }], confirm: true });
  let after = await read(d.order.Id);
  const ro = after.returns.find((x) => x.id === made.returnOrderId);
  assert.equal(ro.receivable, true);
  assert.equal(after.lines.find((x) => x.id === l.id).returnable, l.returnable - 1, 'on a return order, it can’t be returned again');
  const line = ro.lines[0];
  const none = await act({ op: 'receive.preview', returnOrderId: ro.id, orderSummaryId: d.order.Id, reason: 'Defective', lines: [{ id: line.id, orderItemSummaryId: l.id, received: 1, rejected: 1, rejectReason: 'Damaged Item' }] });
  assert.equal(none.nothingBack, true);
  const r = await act({ op: 'receive.submit', returnOrderId: ro.id, orderSummaryId: d.order.Id, reason: 'Defective', lines: [{ id: line.id, orderItemSummaryId: l.id, received: 1 }], confirm: true });
  assert.ok(r.changeOrderId && r.refund.started);
  after = await read(d.order.Id);
  assert.deepEqual([after.returns.find((x) => x.id === ro.id).status, after.returns.find((x) => x.id === ro.id).receivable], ['Closed', false]);
  assert.equal(after.lines.find((x) => x.id === l.id).returned, l.returned + 1);
});

test('an exchange refuses replacements that cost more, then places a return order and an exchange order from the cart', async () => {
  const { demo, act, read, byStatus } = await setup();
  const d = await byStatus('Fulfilled'), l = d.lines.find((x) => x.returnable > 0);
  const socks = (await demo.route(`/api/cs/products?q=socks&store=${d.store.id}&account=${d.order.AccountId}`)).list.find((x) => x.productId);
  const cart = (n) => act({ op: 'cart.build', storeId: d.store.id, accountId: d.order.AccountId, lines: [{ productId: socks.productId, quantity: n }] });
  const b = { orderSummaryId: d.order.Id, storeId: d.store.id, accountId: d.order.AccountId, reason: 'Wrong Item', changeReason: 'Wrong Item', lines: [{ id: l.id, quantity: 1 }] };
  await assert.rejects(act({ op: 'exchange.submit', ...b, cartId: (await cart(40)).cartId, confirm: true }), /more than what comes back/);
  assert.equal((await read(d.order.Id)).returns.length, d.returns.length, 'nothing made');
  const r = await act({ op: 'exchange.submit', ...b, cartId: (await cart(1)).cartId, confirm: true });
  assert.ok(r.returnOrderId && r.exchangeOrderId && r.returnOrderLive.ok);
  assert.ok((await read(d.order.Id)).returns.some((x) => x.id === r.returnOrderId));
  assert.equal((await read(r.exchangeOrderId)).order.SalesChannel.SalesChannelName, 'Exchange');
});

test('an exchange order is paid by its hold and its return, as Order Management pays one: nothing is missing, nothing is offered', async () => {
  const { demo, act, read, byStatus } = await setup();
  const d = await byStatus('Fulfilled'), returnable = async () => (await read(d.order.Id)).lines.find((x) => x.returnable > 0);
  const socks = (await demo.route(`/api/cs/products?q=socks&store=${d.store.id}&account=${d.order.AccountId}`)).list.find((x) => x.productId);
  // Previewed first with the cart's total, as the panel does: a paid exchange is held to what its preview told.
  const place = async (n, more = {}) => {
    const { cartId } = await act({ op: 'cart.build', storeId: d.store.id, accountId: d.order.AccountId, lines: [{ productId: socks.productId, quantity: n }] });
    const b = { orderSummaryId: d.order.Id, storeId: d.store.id, accountId: d.order.AccountId, reason: 'Wrong Item', changeReason: 'Wrong Item',
      lines: [{ id: (await returnable()).id, quantity: 1 }], cartId, cartTotal: (await demo.route(`/api/cs/cart/${cartId}`)).breakdown.totals.total, ...more };
    await act({ op: 'exchange.preview', ...b });
    return act({ op: 'exchange.submit', ...b, confirm: true });
  };
  // Cheaper replacements: no payment of its own, and its return pays for all of it.
  const cheap = await place(1), x = await read(cheap.exchangeOrderId);
  assert.equal(cheap.paid, null);
  assert.deepEqual([x.money.missing, x.money.flags, x.money.methods, x.can.pay], [0, [], [], false]);
  assert.deepEqual(x.money.exchange, { returnOrderId: cheap.returnOrderId, number: (await read(d.order.Id)).returns.find((r) => r.id === cheap.returnOrderId).number, covers: x.order.GrandTotalAmount });
  // Dearer ones: a hold for the difference, and the return for the rest.
  const dear = await place(40, { pay: { use: { paymentSummaryId: d.cards[0].paymentSummaryId } } }), y = await read(dear.exchangeOrderId);
  assert.deepEqual([y.money.held, y.money.exchange.covers, y.money.missing, y.can.pay], [dear.paid.amount, dear.balances.refundable, 0, false]);
  assert.equal(Math.round((y.money.held + y.money.exchange.covers) * 100) / 100, y.order.GrandTotalAmount);
  // The gate takes nothing for the return's value.
  await assert.rejects(act({ op: 'pay.preview', orderSummaryId: dear.exchangeOrderId, amount: dear.balances.refundable, use: { paymentSummaryId: y.cards[0].paymentSummaryId } }), /Nothing is missing/);
});

test('at a warehouse: cancel there, move elsewhere; where routing didn’t: fulfil; once shipped: reship at no charge', async () => {
  const { act, read, byStatus } = await setup();
  let d = await byStatus('Waiting to Fulfill');
  const fo = d.fulfillment.find((f) => f.open), [a, b2] = fo.lines;
  const c = await act({ op: 'focancel.submit', fulfillmentOrderId: fo.id, orderSummaryId: d.order.Id, reason: 'Wrong Quantity', lines: [{ id: a.id, orderItemSummaryId: a.orderItemSummaryId, quantity: 1 }], confirm: true });
  assert.equal(c.cancelled, true);
  d = await read(d.order.Id);
  assert.equal(d.fulfillment.find((f) => f.id === fo.id).lines.find((x) => x.id === a.id).qty, 0, 'released from the warehouse');
  const to = d.locations.find((x) => x.name !== fo.location);
  await assert.rejects(act({ op: 'fomove.preview', fulfillmentOrderId: fo.id, orderSummaryId: d.order.Id, locationId: d.locations.find((x) => x.name === fo.location).id, lines: [{ id: b2.id, orderItemSummaryId: b2.orderItemSummaryId, quantity: 1 }] }), /already there/);
  const m = await act({ op: 'fomove.submit', fulfillmentOrderId: fo.id, orderSummaryId: d.order.Id, locationId: to.id, lines: [{ id: b2.id, orderItemSummaryId: b2.orderItemSummaryId, quantity: 1 }], confirm: true });
  d = await read(d.order.Id);
  assert.deepEqual([d.fulfillment.find((f) => f.id === fo.id).status, d.fulfillment.find((f) => f.id === m.fulfillmentOrderIds[0]).location], ['Cancelled', to.name]);

  const ap = await byStatus('Approved'), l = ap.lines.find((x) => x.toFulfill > 0);
  assert.equal(ap.can.focreate, true);
  const fc = await act({ op: 'focreate.submit', orderSummaryId: ap.order.Id, locationId: ap.locations[0].id, lines: [{ id: l.id, quantity: l.toFulfill }], confirm: true });
  assert.equal((await read(ap.order.Id)).lines.find((x) => x.id === l.id).toFulfill, 0);
  assert.ok(fc.fulfillmentOrderIds[0]);

  const sh = await byStatus('Fulfilled'), done = sh.fulfillment.find((f) => f.closed), rl = sh.lines.find((x) => x.toReship > 0);
  const rs = await act({ op: 'reship.submit', orderSummaryId: sh.order.Id, accountId: sh.order.AccountId, deliveryMethodId: sh.groups[0].methodId, locationId: sh.locations[0].id,
    address: { name: 'Avery Chen', street: '1 Main', city: 'Austin', country: 'US' }, lines: [{ id: rl.id, quantity: 1, ordered: rl.ordered }], confirm: true });
  const after = await read(sh.order.Id);
  assert.ok(after.fulfillment.find((f) => f.id === rs.fulfillmentOrderId).reship);
  assert.equal(after.lines.find((x) => x.id === rl.id).toReship, rl.toReship - 1);
  assert.ok(done);
});

test('Mark fulfilled: the panel’s request closes a warehouse’s fulfillment order with its shipment, and the order shows both', async () => {
  const { demo, act, read, byStatus } = await setup(), X = FULFILLMENT_PANELS.fofulfil;
  const d = await byStatus('Waiting to Fulfill'), fo = d.fulfillment.find((f) => X.can(d, f));
  assert.ok(fo, 'a sample order has a fulfillment order to mark fulfilled');
  const p = { f: { ...X.init(d, fo), tracking: '1Z999AA1', carrier: 'UPS', link: 'https://www.ups.com/track?tracknum=1Z999AA1', day: '2026-11-03' } }, b = X.request(p, d, fo);
  assert.equal(X.missing(p, d, b, fo), null);
  assert.deepEqual(b.lines.map((x) => [x.id, x.quantity]), fo.lines.filter((x) => x.qty > 0).map((x) => [x.id, x.qty]), 'the whole fulfillment order');
  assert.ok(!JSON.stringify(b).includes(d.groups[0].street), 'no address in the request');
  assert.deepEqual(await act(b), { op: 'fofulfil.preview', preview: null, estimate: true });
  const r = await act({ ...b, op: 'fofulfil.submit', confirm: true });
  const after = await read(d.order.Id), f = after.fulfillment.find((x) => x.id === fo.id);
  assert.deepEqual([f.status, f.closed, X.can(after, f)], ['Fulfilled', true, false]);
  for (const x of b.lines) assert.ok(after.lines.find((l) => l.id === x.orderItemSummaryId).fulfilled >= x.quantity, 'fulfilled on the order');
  const ship = await demo.route(`/api/cs/record/Shipment/${r.shipmentId}`);
  assert.deepEqual([ship.status, ship.fields.find((x) => x.label === 'Tracking number').value, ship.up.id], ['Shipped', '1Z999AA1', fo.id]);
  await assert.rejects(act({ ...b, op: 'fofulfil.submit', confirm: true }), /only a fulfillment order a warehouse has/, 'once only');
  // Without a shipment, and the panel's own checks.
  assert.equal(X.request({ f: { ...p.f, ship: false } }, d, fo).shipment, null);
  const invalid = X.request({ f: { ...p.f, link: 'ups.com' } }, d, fo);
  assert.match(X.missing(p, d, invalid, fo), /HTTPS tracking link/);
  assert.equal(X.missing(p, d, { ...invalid, lines: [] }, fo), 'Nothing is left on this fulfillment order.');
  assert.ok(!X.can(d, { ...fo, type: 'In Store Pickup' }) && !X.can(d, { ...fo, category: 'DRAFT' }), 'not a pickup, nor a Draft');
});

test('Agentforce fills in Mark fulfilled with what the carrier gave, nothing else, and leaves what isn’t right to the person', () => {
  const d = { lines: [], carriers: ['FedEx', 'UPS', 'USPS'] }, blank = () => ({ ship: true, tracking: '', carrier: '', link: '', day: '' });
  const f = blank(), notes = applyFill('fofulfil', f, { tracking: '1Z999AA1', carrier: 'ups', trackingUrl: 'javascript:alert(1)', expected: 'soon', address: '1 Main St' }, d);
  assert.deepEqual(f, { ...blank(), tracking: '1Z999AA1', carrier: 'UPS' });
  assert.equal(notes.length, 2, notes.join(' '));
  const g = blank();
  applyFill('fofulfil', g, { shipment: false, tracking: '1Z999AA1', expected: '2026-11-03' }, d);
  assert.deepEqual(g, { ...blank(), ship: false });
  const h = blank();
  applyFill('fofulfil', h, { trackingUrl: 'https://www.ups.com/track?tracknum=1Z999AA1', expected: '2026-11-03' }, d);
  assert.deepEqual([h.link, h.day], ['https://www.ups.com/track?tracknum=1Z999AA1', '2026-11-03']);
});

test('a swap is one change order on an order that hasn’t shipped: the line down, the replacement added', async () => {
  const { act, read, byStatus } = await setup();
  const d = await byStatus('Approved'), l = d.lines.find((x) => x.editable), other = d.lines.find((x) => x !== l);
  const b = { orderSummaryId: d.order.Id, reason: 'Wrong Item', line: { id: l.id, quantity: 1, from: l.qty, unitPrice: l.unitPrice },
    add: { productId: other.productId, name: other.name, groupId: l.groupId, quantity: 1, unitPrice: l.unitPrice, lineAmount: l.unitPrice } };
  const p = await act({ op: 'swap.preview', ...b });
  assert.ok(p.preview);
  const r = await act({ op: 'swap.submit', ...b, confirm: true });
  assert.ok(r.submitted && r.changeOrderId);
  const after = await read(d.order.Id);
  assert.equal(after.lines.find((x) => x.id === l.id).qty, l.qty - 1);
  assert.equal(after.lines.length, d.lines.length + 1);
});

test('an exchange a few cents over has the cents taken off the exchange order afterwards, through Adjust', async () => {
  const { demo, act, read, byStatus } = await setup();
  const d = await byStatus('Fulfilled'), l = d.lines.find((x) => x.returnable > 0);
  // The replacement daypack sells for $99. This adjustment leaves $98.99 refundable including tax.
  await act({ op: 'adjust.submit', orderSummaryId: d.order.Id, reason: 'Other', confirm: true, lines: [{ id: l.id, value: 27.55 }] });
  const { cartId } = await act({ op: 'cart.build', storeId: d.store.id, accountId: d.order.AccountId, lines: [{ productId: l.productId, quantity: 1 }] });
  const r = await act({ op: 'exchange.submit', orderSummaryId: d.order.Id, storeId: d.store.id, accountId: d.order.AccountId, reason: 'Wrong Item', changeReason: 'Wrong Item', lines: [{ id: l.id, quantity: 1 }], cartId, confirm: true });
  assert.equal(r.rounding, 0.01);
  const before = (await read(r.exchangeOrderId)).order.GrandTotalAmount;
  hooks.j = (url, opts) => demo.route(url, opts);
  const done = await EXCHANGE_PANELS.exchange.after(r, d);
  assert.deepEqual(done.roundingDone, { ok: true, amount: 0.01 });
  assert.equal((await read(r.exchangeOrderId)).order.GrandTotalAmount, Math.round((before - 0.01) * 100) / 100);
  assert.equal((await EXCHANGE_PANELS.exchange.after(r, d)).roundingDone.ok, false, 'the correction was consumed');
  const even = { ...r, rounding: 0 };
  assert.equal(await EXCHANGE_PANELS.exchange.after(even, d), even, 'nothing over: nothing to do');
  assert.equal((await EXCHANGE_PANELS.exchange.after({ ...r, rounding: 0.01, exchangeOrderId: null }, d)).roundingDone.ok, false);
  await assert.rejects(act({ op: 'rounding.submit', exchangeOrderId: r.exchangeOrderId, lineId: l.id, amount: 0.5, reason: 'Other', confirm: true }), /Only a rounding difference/);
});

test('part of an order sent to a second ship-to brings its own delivery charge', async () => {
  const { act, read, byStatus } = await setup();
  const d = await byStatus('Approved'), l = d.lines.find((x) => x.editable && x.qty > 1) || d.lines.find((x) => x.editable), c = d.charges[0];
  const b = { orderSummaryId: d.order.Id, reason: 'Other', lines: [{ id: l.id, quantity: l.qty - 1, unitPrice: l.unitPrice, lineAmount: (l.qty - 1) * l.unitPrice }],
    newGroups: [{ ref: 'g1', methodId: d.groups[0].methodId, address: { name: 'Avery Chen', street: '500 Oak St', city: 'Denver', country: 'US' } }],
    add: [{ productId: l.productId, name: l.name, newGroup: 'g1', quantity: 1, unitPrice: l.unitPrice, lineAmount: l.unitPrice },
      { kind: 'charge', productId: c.productId, name: c.name, newGroup: 'g1', quantity: 1, unitPrice: 5.99, lineAmount: 5.99 }] };
  assert.ok(c.productId, 'the delivery charge has a product to copy');
  await act({ op: 'change.submit', ...b, confirm: true });
  const after = await read(d.order.Id), g2 = after.groups[1];
  assert.deepEqual(after.charges.filter((x) => x.groupId === g2.id).map((x) => x.unitPrice), [5.99]);
  assert.equal(Math.round((after.order.TotalAdjustedDeliveryAmount - d.order.TotalAdjustedDeliveryAmount) * 100) / 100, 5.99);
  assert.equal(after.lines.length, d.lines.length + 1, 'the charge isn’t a product line');
});

// An exchange that costs more at the store's prices, with the agent's raise of 0.50 a pair on 40 pairs of socks (20.00 more),
// as the panel sends it: the cart's total, the changes over the store's prices, and the card on file for what it costs more.
async function raising() {
  const s = await setup();
  const d = await s.byStatus('Fulfilled'), l = d.lines.find((x) => x.returnable > 0), use = { paymentSummaryId: d.cards[0].paymentSummaryId };
  const socks = (await s.demo.route(`/api/cs/products?q=socks&store=${d.store.id}&account=${d.order.AccountId}`)).list.find((x) => x.productId);
  const { cartId } = await s.act({ op: 'cart.build', storeId: d.store.id, accountId: d.order.AccountId, lines: [{ productId: socks.productId, quantity: 40 }] });
  const bd = (await s.demo.route(`/api/cs/cart/${cartId}`)).breakdown, fromUnit = bd.lines.find((x) => x.productId === socks.productId && !x.partOf).unit;
  const b = { orderSummaryId: d.order.Id, storeId: d.store.id, accountId: d.order.AccountId, reason: 'Wrong Item', changeReason: 'Wrong Item', lines: [{ id: l.id, quantity: 1 }],
    cartId, cartTotal: bd.totals.total, pay: { use }, changes: [{ productId: socks.productId, quantity: 40, fromUnit, unitPrice: fromUnit + 0.5, fromTax: 0, tax: 0 }], raise: 20 };
  // The raise after placing: the socks' line on the exchange order, `by` more a pair.
  const raise = async (eo, by) => { const sl = (await s.read(eo)).lines.find((x) => x.productId === socks.productId);
    const lineAmount = r2(sl.lineAmount + by * sl.qty);
    return { exchangeOrderId: eo, reason: 'Other', lines: [{ id: sl.id, quantity: sl.qty, unitPrice: r2(sl.unitPrice + by), lineAmount }] }; };
  return { ...s, d, b, use, fromUnit, raise };
}

test('an exchange’s raise goes on its exchange order, and what it leaves owed is held there', async () => {
  const { act, read, b, use, raise } = await raising();
  await act({ op: 'exchange.preview', ...b });
  const r = await act({ op: 'exchange.submit', ...b, confirm: true });
  assert.equal(r.raise, 20);
  assert.ok(r.paid.amount > 0, 'what it costs more at the store’s prices is held as it’s placed');
  const up = await raise(r.exchangeOrderId, 0.5), p = await act({ op: 'raise.preview', ...up });
  assert.deepEqual([p.raise, p.agreed, p.fits], [20, 20, true]);
  const done = await act({ op: 'raise.submit', ...up, confirm: true });
  assert.deepEqual([done.submitted, !!done.changeOrderId, done.raised, done.due], [true, true, 20, 20]);
  assert.equal((await read(r.exchangeOrderId)).money.missing, 20);
  const pay = { exchangeOrderId: r.exchangeOrderId, amount: 20, use };
  assert.deepEqual((await act({ op: 'raisepay.preview', ...pay })).preview, { amount: 20, on: { label: 'Visa - 4242' } });
  const paid = await act({ op: 'raisepay.submit', ...pay, confirm: true });
  assert.deepEqual([paid.submitted, paid.amount, paid.on], [true, 20, { label: 'Visa - 4242' }]);
  assert.equal((await read(r.exchangeOrderId)).money.missing, 0);
  await assert.rejects(act({ op: 'raisepay.submit', ...pay, confirm: true }), /already/);
});

test('the sample org refuses what the gate refuses', async () => {
  const { act, b, d, use, fromUnit, raise } = await raising();
  await assert.rejects(act({ op: 'exchange.preview', ...b, changes: [{ ...b.changes[0], unitPrice: fromUnit - 1 }] }), /only go up/);
  await assert.rejects(act({ op: 'exchange.preview', ...b, cartTotal: null }), /Price the replacements in the store first/);
  await assert.rejects(act({ op: 'exchange.submit', ...b, confirm: true }), (e) => /aren’t the ones previewed/.test(e.message) && e.code === 422, 'never previewed');
  await act({ op: 'exchange.preview', ...b });
  await assert.rejects(act({ op: 'exchange.submit', ...b, changes: [{ ...b.changes[0], unitPrice: fromUnit + 1 }], raise: 40, confirm: true }), /aren’t the ones previewed/);
  const r = await act({ op: 'exchange.submit', ...b, confirm: true }), eo = r.exchangeOrderId;
  // 1.00 a pair is 40.00, not the 20.00 agreed; a line at another quantity, or anything but prices and tax, isn't a raise.
  const over = await raise(eo, 1), up = await raise(eo, 0.5);
  for (const op of ['raise.preview', 'raise.submit']) {
    await assert.rejects(act({ op, ...over, confirm: true }), (e) => /unit price increase agreed/.test(e.message) && e.code === 422);
  }
  await assert.rejects(act({ op: 'raise.submit', ...up, lines: [{ ...up.lines[0], quantity: 39 }], confirm: true }), /only the replacements’ prices and tax/);
  await assert.rejects(act({ op: 'raise.submit', ...up, add: [{}], confirm: true }), /only the replacements’ prices and tax/);
  const pay = { exchangeOrderId: eo, amount: 20, use };
  await assert.rejects(act({ op: 'raisepay.submit', ...pay, confirm: true }), /waiting for its payment/, 'not before the raise is on');
  await act({ op: 'raise.submit', ...up, confirm: true });
  await assert.rejects(act({ op: 'raise.submit', ...up, confirm: true }), (e) => /already on this exchange order/.test(e.message) && e.code === 422);
  await assert.rejects(act({ op: 'raisepay.submit', ...pay, amount: 19, confirm: true }), /Take exactly what the change left owed: 20\.00/);
  // The sample test card is declined, and another card can go after it.
  const card = { holder: 'Avery Chen', number: '4000 0000 0000 0002', cvv: '123', month: 12, year: new Date().getFullYear() + 2 }, billing = { street: '1 Main', city: 'Austin', country: 'US' };
  await assert.rejects(act({ op: 'raisepay.submit', ...pay, use: { card, billing }, confirm: true }), (e) => e.declined === true && e.code === 402);
  assert.equal((await act({ op: 'raisepay.submit', ...pay, use: { card: { ...card, number: '4111 1111 1111 1111' }, billing }, confirm: true })).on.last4, '1111');
  // An exchange order the sample org didn't place with a raise.
  await assert.rejects(act({ op: 'raise.submit', exchangeOrderId: d.order.Id, reason: 'Other', lines: [], confirm: true }),
    (e) => e.message === 'This exchange order’s agreed changes aren’t known here: the page was reloaded, or it was placed elsewhere. Open the exchange order to see it.' && e.code === 422);
});

// The page sends what the changes add with them, and the sample org works it out again, as the gate does: another figure (or
// none) is refused before anything is made.
test('the sample org refuses an exchange whose raise isn’t what its changes add', async () => {
  const { demo, act, read, d, b } = await raising(), orders = async () => (await demo.route(`/api/service/customer/${ACC}`)).orders.length, n = await orders();
  const refused = (e) => e.message === 'Preview the exchange again with the customer: its changes aren’t the ones previewed' && e.code === 422;
  for (const raise of [19.84, undefined])
    for (const op of ['exchange.preview', 'exchange.submit']) await assert.rejects(act({ op, ...b, raise, confirm: true }), refused, `${op} ${raise}`);
  await act({ op: 'exchange.preview', ...b });
  await assert.rejects(act({ op: 'exchange.submit', ...b, raise: 19.84, confirm: true }), refused, 'previewed as told, submitted with another figure');
  assert.equal((await read(d.order.Id)).returns.length, d.returns.length, 'no return order made');
  assert.equal(await orders(), n, 'no exchange order placed');
});

test('a paid exchange is held only to what its preview told', async () => {
  const { act, read, d, b, raise } = await raising(), plain = { ...b, changes: undefined, raise: undefined };
  const nothingMade = async (why) => assert.equal((await read(d.order.Id)).returns.length, d.returns.length, `nothing made: ${why}`);
  // Never told what they'd pay: not previewed, or previewed without the cart's total.
  const AGAIN = 'Preview the exchange again with the customer before it’s paid for. The return order made for it was cancelled.';
  await assert.rejects(act({ op: 'exchange.submit', ...plain, confirm: true }), (e) => e.message === AGAIN && e.code === 422, 'not previewed');
  await act({ op: 'exchange.preview', ...plain, cartTotal: null });
  await assert.rejects(act({ op: 'exchange.submit', ...plain, cartTotal: null, confirm: true }), (e) => e.message === AGAIN && e.code === 422, 'no cart total');
  await nothingMade('not told');
  // Told a figure more than 0.05 from Order Management's.
  const back = (await act({ op: 'exchange.preview', ...b, cartTotal: r2(b.cartTotal - 1) })).preview.refundable, owed = r2(b.cartTotal - back);
  await assert.rejects(act({ op: 'exchange.submit', ...b, cartTotal: r2(b.cartTotal - 1), confirm: true }), (e) => e.code === 422
    && e.message === `Order Management says the replacements cost ${owed.toFixed(2)} more than what comes back, not the ${r2(owed - 1).toFixed(2)} the preview showed. Preview it again with the customer. The return order made for it was cancelled.`);
  await nothingMade('another figure');
  // Within 0.05 it goes, holding Order Management's figure; the raise after counts from what the preview told (0.03 less).
  await act({ op: 'exchange.preview', ...b, cartTotal: r2(b.cartTotal - 0.03) });
  const r = await act({ op: 'exchange.submit', ...b, cartTotal: r2(b.cartTotal - 0.03), confirm: true });
  assert.equal(r.paid.amount, owed);
  assert.equal((await act({ op: 'raise.submit', ...(await raise(r.exchangeOrderId, 0.5)), confirm: true })).due, 19.97);
});

test('a new card is checked before anything else', async () => {
  const { act, read, d, b } = await raising();
  const junk = { pay: { use: { card: { holder: 'Avery Chen', number: '4111 1111 1111 1112', cvv: '123', month: 12, year: new Date().getFullYear() + 2 }, billing: { street: '1 Main', city: 'Austin', country: 'US' } } } };
  for (const op of ['exchange.preview', 'exchange.submit']) await assert.rejects(act({ op, ...b, ...junk, confirm: true }), (e) => e.message === 'Check the card number' && e.code === 400, op);
  await assert.rejects(act({ op: 'exchange.preview', ...b, pay: { use: {} } }), (e) => e.message === 'Choose the card' && e.code === 400);
  assert.equal((await read(d.order.Id)).returns.length, d.returns.length, 'nothing made');
});

test('a raise is refused when it takes something off, and its payment when it isn’t this customer’s', async () => {
  const { act, read, b, use, raise } = await raising();
  // Placed for another customer than the order's: the raise goes on, but nothing is taken for it.
  const other = { ...b, accountId: 'DACC00000000002' };
  await act({ op: 'exchange.preview', ...other });
  const eo = (await act({ op: 'exchange.submit', ...other, confirm: true })).exchangeOrderId;
  // Removing the promotion would put the price up further. Offsetting that with a tax cut may hit the right total,
  // but the raise must still refuse the tax decrease shown in its preview.
  const up = await raise(eo, 0.5), edit = up.lines[0], tl = (await read(eo)).lines.find((x) => x.id === edit.id).taxLines[0];
  const gross = r2(edit.quantity * edit.unitPrice), taxCut = r2(gross - edit.lineAmount);
  assert.ok(taxCut > 0);
  const down = { ...up, lines: [{ ...edit, lineAmount: gross }], taxes: [{ id: tl.id, amount: r2(tl.amount - taxCut) }] };
  assert.deepEqual(await act({ op: 'raise.preview', ...down }).then((p) => [p.raise, p.fits]), [20, false]);
  await assert.rejects(act({ op: 'raise.submit', ...down, confirm: true }),
    (e) => e.message === 'Order Management’s preview takes something off the exchange order, so nothing was changed' && e.code === 422);
  await act({ op: 'raise.submit', ...(await raise(eo, 0.5)), confirm: true });
  const NOT_THEIRS = 'The exchange order and the order it came from aren’t both this customer’s, so nothing was taken';
  for (const op of ['raisepay.preview', 'raisepay.submit'])
    await assert.rejects(act({ op, exchangeOrderId: eo, amount: 20, use, confirm: true }), (e) => e.message === NOT_THEIRS && e.code === 422, op);
  assert.equal((await read(eo)).money.missing, 20, 'nothing held');
});

test('each agreed change goes with one line, two of the same quantity too', async () => {
  const { demo, act, read, byStatus } = await setup();
  const d = await byStatus('Fulfilled'), l = d.lines.find((x) => x.returnable > 0), find = async (q) => (await demo.route(`/api/cs/products?q=${q}&store=${d.store.id}&account=${d.order.AccountId}`)).list.find((x) => x.productId);
  const socks = await find('socks'), mug = await find('mug');
  const { cartId } = await act({ op: 'cart.build', storeId: d.store.id, accountId: d.order.AccountId, lines: [{ productId: socks.productId, quantity: 2 }, { productId: mug.productId, quantity: 2 }] });
  const bd = (await demo.route(`/api/cs/cart/${cartId}`)).breakdown, unit = (p) => bd.lines.find((x) => x.productId === p.productId).unit;
  // Two of each, 0.50 a pair and 1.00 a mug more (3.00), well within what comes back.
  const b = { orderSummaryId: d.order.Id, storeId: d.store.id, accountId: d.order.AccountId, reason: 'Wrong Item', changeReason: 'Wrong Item', lines: [{ id: l.id, quantity: 1 }], cartId, cartTotal: bd.totals.total,
    changes: [[socks, 0.5], [mug, 1]].map(([p, by]) => ({ productId: p.productId, quantity: 2, fromUnit: unit(p), unitPrice: unit(p) + by, fromTax: 0, tax: 0 })), raise: 3 };
  await act({ op: 'exchange.preview', ...b });
  const r = await act({ op: 'exchange.submit', ...b, confirm: true }), xo = await read(r.exchangeOrderId);
  assert.deepEqual([r.raise, r.paid], [3, null]);
  const line = (p, by) => { const x = xo.lines.find((y) => y.productId === p.productId), lineAmount = r2(x.lineAmount + 2 * by);
    return { id: x.id, quantity: 2, unitPrice: r2(x.unitPrice + by), lineAmount }; };
  const up = { exchangeOrderId: r.exchangeOrderId, reason: 'Other' };
  await assert.rejects(act({ op: 'raise.submit', ...up, lines: [line(socks, 0.5), line(mug, 1), line(socks, 0.5)], confirm: true }), /only the replacements’ prices and tax/, 'a third line');
  const done = await act({ op: 'raise.submit', ...up, lines: [line(mug, 1), line(socks, 0.5)], confirm: true });
  assert.deepEqual([done.raised, done.due], [3, 0], 'what comes back covers it');
  await assert.rejects(act({ op: 'raisepay.preview', exchangeOrderId: r.exchangeOrderId, amount: 3, use: { paymentSummaryId: d.cards[0].paymentSummaryId } }), /Nothing is owed for the change/);
});

test('the raise’s payment takes a card on either order, and no other', async () => {
  const { act, d, b, raise } = await raising();
  await act({ op: 'exchange.preview', ...b });
  const eo = (await act({ op: 'exchange.submit', ...b, confirm: true })).exchangeOrderId;
  await act({ op: 'raise.submit', ...(await raise(eo, 0.5)), confirm: true });
  // The order's second card was never on the exchange order.
  const master = d.cards.find((c) => /Mastercard/.test(c.label)), pay = (paymentSummaryId) => ({ exchangeOrderId: eo, amount: 20, use: { paymentSummaryId } });
  assert.deepEqual((await act({ op: 'raisepay.preview', ...pay(master.paymentSummaryId) })).preview, { amount: 20, on: { label: master.label } });
  await assert.rejects(act({ op: 'raisepay.submit', ...pay('DOP000000000001'), confirm: true }), (e) => e.message === 'That card isn’t on this order' && e.code === 400, 'a card on neither');
  assert.deepEqual((await act({ op: 'raisepay.submit', ...pay(master.paymentSummaryId), confirm: true })).on, { label: master.label });
});
