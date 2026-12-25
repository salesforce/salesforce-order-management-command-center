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
// The order page's panels take whole bundles: what each builds for a bundle picked by its main line, what it says when it's
// too many or can't go, and that the sample org takes the result through to submit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDemo } from "../../../public/service-center/demo.js";
import { panelRequest, panelMissing } from "../../../public/service-center/order.js";
import { RETURN_PANELS } from "../../../public/service-center/returns.js";
import { MONEY_PANELS } from "../../../public/service-center/money.js";

const AVERY = 'DACC00000000001', SAM = 'DACC00000000003';
async function setup() {
  const demo = createDemo({ latency: false }), read = (id) => demo.route(`/api/cs/order/${id}`);
  const act = (b) => demo.route('/api/cs/action', { method: 'POST', body: JSON.stringify(b) });
  const kit = async (acc, status) => (await Promise.all((await demo.route(`/api/service/customer/${acc}`)).orders.map((o) => read(o.Id)))).find((d) => d.bundles.length && d.order.Status === status);
  return { demo, read, act, kit };
}
const names = (d, lines) => lines.map((x) => [d.lines.find((l) => l.id === x.id).name, x.quantity ?? x.value]);
const id = (d, name) => d.lines.find((l) => l.name === name).id;
const cancelPanel = (qty) => ({ kind: 'cancel', f: { reason: 'Other', qty, shipping: false, where: { mode: 'back' } }, preview: null });

test('cancel sends a bundle whole, and says when it’s too many', async () => {
  const { kit, act, read } = await setup(), d = await kit(AVERY, 'Approved'), K = id(d, 'Summit camp kit');
  const b = panelRequest(cancelPanel({ [K]: '1' }), d);
  assert.deepEqual(names(d, b.lines), [['Summit camp kit', 1], ['Trailhead 2 tent', 1], ['Ember stove', 1], ['Fuel canister', 2], ['Camp chair', 1]]);
  assert.equal(panelMissing(cancelPanel({ [K]: '3' }), d, panelRequest(cancelPanel({ [K]: '3' }), d)), 'At most 2 of Summit camp kit can be cancelled.');
  await act({ ...b, op: 'cancel.submit', confirm: true });
  assert.equal((await read(d.order.Id)).bundles[0].cancelable, 1);
});

test('a bundle that’s partly shipped can’t be cancelled, and the panel says why', async () => {
  const { kit } = await setup(), d = await kit(SAM, 'Waiting to Fulfill'), M = id(d, 'Trek day kit'), p = cancelPanel({ [M]: '1' });
  assert.equal(panelMissing(p, d, panelRequest(p, d)), 'Its Insulated bottle 1L has shipped and its Ridge 28L daypack hasn’t.');
});

test('a discount on a bundle is shared over its priced lines', async () => {
  const { kit } = await setup(), d = await kit(AVERY, 'Approved'), K = id(d, 'Summit camp kit');
  const p = { kind: 'adjust', f: { reason: 'Other', kind: 'amount', withTax: false, value: { [K]: '10' }, note: '', where: { mode: 'back' } }, preview: null };
  assert.deepEqual(names(d, panelRequest(p, d).lines), [['Summit camp kit', 8.77], ['Camp chair', 1.23]]);
  assert.equal(panelMissing(p, d, panelRequest(p, d)), null);
});

test('return and return order send a bundle whole', async () => {
  const { kit, act, read } = await setup(), d = await kit(AVERY, 'Fulfilled'), K = id(d, 'Summit camp kit');
  for (const kind of ['return', 'rma']) {
    const x = RETURN_PANELS[kind], p = { kind, f: { ...x.init(d), reason: 'Defective', qty: { [K]: '1' } } }, b = x.request(p, d);
    assert.deepEqual(names(d, b.lines), [['Summit camp kit', 1], ['Trailhead 2 tent', 1], ['Ember stove', 1], ['Fuel canister', 2], ['Trail guide', 1], ['Camp chair', 1]], kind);
    assert.equal(x.missing(p, d, b), null);
    assert.equal(x.missing({ ...p, f: { ...p.f, qty: { [K]: '2' } } }, d, x.request({ ...p, f: { ...p.f, qty: { [K]: '2' } } }, d)), 'At most 1 of Summit camp kit can be returned.');
  }
  const b = RETURN_PANELS.return.request({ kind: 'return', f: { reason: 'Defective', qty: { [K]: '1' }, shipping: false } }, d);
  await act({ ...b, op: 'return.submit', confirm: true });
  assert.equal((await read(d.order.Id)).bundles[0].returnable, 0);
});

test('a credit goes over a bundle’s priced lines together', async () => {
  const { kit } = await setup(), d = await kit(AVERY, 'Fulfilled');
  const b = MONEY_PANELS.credit.request({ kind: 'credit', f: { amount: '10', reason: 'Other', note: '' } }, d);
  assert.deepEqual(b.lines.map((l) => d.lines.find((x) => x.id === l.id).name), ['Summit camp kit', 'Camp chair']);
});

test('an exchange takes a bundle back whole', async () => {
  const { EXCHANGE_PANELS } = await import("../../../public/service-center/exchange.js");
  const { kit } = await setup(), d = await kit(AVERY, 'Fulfilled'), K = id(d, 'Summit camp kit'), x = EXCHANGE_PANELS.exchange;
  const p = { kind: 'exchange', f: { ...x.init(d), reason: 'Defective', qty: { [K]: '1' } }, cart: null };
  assert.deepEqual(names(d, x.request(p, d).lines).map(([n]) => n), ['Summit camp kit', 'Trailhead 2 tent', 'Ember stove', 'Fuel canister', 'Trail guide', 'Camp chair']);
  const two = { ...p, f: { ...p.f, qty: { [K]: '2' } } };
  assert.equal(x.missing(two, d, x.request(two, d)), 'At most 1 of Summit camp kit can be returned.');
});

// ---------- Edit, adding a bundle, repricing, Swap ----------
const editPanel = async (f) => { const { initExtras } = await import("../../../public/service-center/edit-extras.js");
  return { kind: 'edit', f: { reason: 'Other', pricing: 'inline', qty: {}, price: {}, add: [], groupId: null, ship: null, methodId: null, pq: '', presults: null, x: initExtras(), where: { mode: 'back' }, ...f }, preview: null }; };
const changed = (d, b) => b.lines.map((x) => [d.lines.find((l) => l.id === x.id).name, x.quantity, x.unitPrice, x.lineAmount]);

test('an edit changes a bundle’s quantity whole; its price alone is fine', async () => {
  const { kit } = await setup(), d = await kit(AVERY, 'Approved'), K = id(d, 'Summit camp kit');
  assert.deepEqual(changed(d, panelRequest(await editPanel({ qty: { [K]: '1' } }), d)),
    [['Summit camp kit', 1, 249, 249], ['Trailhead 2 tent', 1, 0, 0], ['Ember stove', 1, 0, 0], ['Fuel canister', 2, 0, 0], ['Camp chair', 1, 35, 35]]);
  assert.deepEqual(changed(d, panelRequest(await editPanel({ qty: { [K]: '0' } }), d)).map(([n, q]) => [n, q]),
    [['Summit camp kit', 0], ['Trailhead 2 tent', 0], ['Ember stove', 0], ['Fuel canister', 0], ['Trail guide', 0], ['Camp chair', 0]]);
  assert.deepEqual(changed(d, panelRequest(await editPanel({ price: { [K]: '239' } }), d)), [['Summit camp kit', 2, 239, 478]]);
});

test('an added bundle goes with its parts', async () => {
  const { kit } = await setup(), d = await kit(AVERY, 'Approved');
  const parts = [{ productId: 'DP0050000000000', name: 'Ridge 28L daypack', quantity: 1 }, { productId: 'DP0110000000000', name: 'Insulated bottle 1L', quantity: 1 }];
  const b = panelRequest(await editPanel({ add: [{ productId: 'DP0250000000000', name: 'Trek day kit', quantity: 1, unitPrice: 89, listPrice: 89, groupId: d.groups[0].id, parts }] }), d);
  assert.deepEqual(b.add[0].parts, parts);
});

// A real kit's parts are its catalog components, which never count against the discount policy: the page holds them to the
// parts the catalog gave it, the sample org (as the gate) to its catalog. Riley's order has the day kit's bottle at $36,
// under the sample store's Block policy of 20% or $50; a part that isn't the kit's is held as a plain add, and refused.
test('an added kit’s real parts don’t count against the discount policy, on the page and in the gate; a made-up part does', async () => {
  const { demo, read, act } = await setup(), RILEY = 'DACC00000000004';
  const d = (await Promise.all((await demo.route(`/api/service/customer/${RILEY}`)).orders.map((o) => read(o.Id)))).find((x) => x.order.Status === 'Approved' && x.lines.some((l) => l.name === 'Insulated bottle 1L'));
  const bottle = d.lines.find((l) => l.name === 'Insulated bottle 1L'), KIT2 = 'DP0250000000000';
  assert.equal(bottle.unitPrice, 36);
  const { parts } = await demo.route(`/api/cs/bundle/${KIT2}`);
  assert.ok(parts.some((x) => x.productId === bottle.productId), 'the bottle is one of the day kit’s components');
  const p = await editPanel({ add: [{ productId: KIT2, name: 'Trek day kit', quantity: 1, unitPrice: 89, listPrice: 89, groupId: d.groups[0].id, parts }] }), b = panelRequest(p, d);
  assert.equal(panelMissing(p, d, b), null, 'the page: nothing held to the bottle’s $36');
  assert.ok((await act({ ...b, op: 'change.preview', orderSummaryId: d.order.Id })).preview, 'the gate: the same');
  const fake = { ...b, add: [{ ...b.add[0], productId: 'DP0060000000000', name: 'Down vest', parts: [{ productId: bottle.productId, name: bottle.name, quantity: 2 }] }] };
  await assert.rejects(act({ ...fake, op: 'change.preview', orderSummaryId: d.order.Id }), /Refused by policy: This takes \$72\.00 off/, 'two bottles at $0 under a vest');
});

test('where a bundle can’t be added, the search says why', async () => {
  const { bundleBlock } = await import("../../../public/service-center/panel-kit.js");
  const { kit } = await setup(), here = await kit(AVERY, 'Approved'), there = await kit('DACC00000000006', 'Fulfilled');
  const hit = { productId: 'DP0250000000000', name: 'Trek day kit', bundle: 'ok', why: null };
  assert.equal(bundleBlock(here, hit), null);
  assert.equal(bundleBlock(there, hit), 'Bundles can’t be ordered in a B2C Commerce store');
  assert.equal(bundleBlock({ ...here, addBundle: false }, hit), 'Adding a bundle needs API 68 or later');
  assert.equal(bundleBlock(here, { ...hit, bundle: 'configurable', why: 'Order on Behalf Of can’t configure this bundle' }), 'Order on Behalf Of can’t configure this bundle');
  assert.equal(bundleBlock(here, { productId: 'x', name: 'Tee' }), null);
});

test('repricing an order with a bundle sends the bundle’s product, not its parts', async () => {
  const { hooks } = await import("../../../public/service-center/ui.js"), { priceInStore } = await import("../../../public/service-center/panel-kit.js");
  const { kit } = await setup(), d = await kit(AVERY, 'Approved'), sent = [];
  hooks.j = async (url, opts) => { const b = opts?.body ? JSON.parse(opts.body) : null; if (b) sent.push(b);
    return b?.op === 'cart.build' ? { cartId: 'C1', failed: [] } : { cart: { CurrencyIsoCode: d.order.CurrencyIsoCode }, items: [{ Id: 'i1', Product2Id: d.lines[0].productId, Quantity: 2, UnitAdjustedPrice: 239, TotalPriceAfterAllAdjustments: 478 },
      { Id: 'i2', Product2Id: d.lines[1].productId, Quantity: 2, ParentCartItemId: 'i1', TotalPriceAfterAllAdjustments: 0 }], pricing: { status: 'Complete' } }; };
  const r = await priceInStore(d, { qty: {} });
  assert.deepEqual(sent.map((b) => b.op), ['cart.build', 'cart.price']);
  assert.equal(sent[0].currencyIsoCode, d.order.CurrencyIsoCode);
  assert.deepEqual(sent[0].lines.map((l) => d.lines.find((x) => x.productId === l.productId).name), ['Summit camp kit', 'Merino tee']);
  assert.equal(r.prices[d.lines[0].id].unit, 239);
  assert.equal(r.prices[d.lines[1].id], undefined, 'a part keeps its own price');
});

test('a swap takes the bundle down whole', async () => {
  const { EXCHANGE_PANELS } = await import("../../../public/service-center/exchange.js");
  const { kit } = await setup(), d = await kit(AVERY, 'Approved'), K = id(d, 'Summit camp kit'), x = EXCHANGE_PANELS.swap;
  const p = { kind: 'swap', f: { ...x.init(d), reason: 'Other', lineId: K, qty: '1', add: { productId: 'DP0030000000000', name: 'Merino tee', price: 48 }, price: '48' } };
  const b = x.request(p, d);
  assert.deepEqual(b.lines.map((l) => [d.lines.find((y) => y.id === l.id).name, l.quantity, l.from]), [['Summit camp kit', 1, 2], ['Trailhead 2 tent', 1, 2], ['Ember stove', 1, 2], ['Fuel canister', 2, 4], ['Camp chair', 1, 2]]);
  assert.equal(x.missing(p, d, b), null);
});

test('a bundle stays on its ship-to: none of it goes to another one', async () => {
  const { addShip, movedOf, shipParts } = await import("../../../public/service-center/ship-tos.js");
  const { kit } = await setup(), d = await kit(AVERY, 'Approved'), K = id(d, 'Summit camp kit'), tee = id(d, 'Merino tee');
  const p = await editPanel({}), s = addShip(p, d);
  Object.assign(s.ship, { name: 'Avery Chen', street: '1 Elm St', city: 'Austin', state: 'TX', postalCode: '78701', country: 'US' });
  s.move = { [K]: '1', [tee]: '1' };
  assert.deepEqual(Object.keys(movedOf(p, d)), [tee]);
  const sp = shipParts(p, d, { unitOf: (l) => l.unitPrice, qtyOf: (l) => l.qty, name: 'Sales tax' });
  assert.deepEqual(sp.add.map((a) => a.productId), [d.lines.find((l) => l.id === tee).productId], 'only the tee goes there');
});

// ---------- fulfillment orders, reship, receiving, what's expected back ----------
const FP = async () => (await import("../../../public/service-center/fulfillment.js")).FULFILLMENT_PANELS;
const onOrder = (d, lines) => lines.map((x) => [d.lines.find((l) => l.id === (x.orderItemSummaryId || x.id)).name, x.quantity ?? x.received]);

test('a fulfillment order is made, cancelled and moved by whole bundles', async () => {
  const F = await FP(), { kit, act, read } = await setup(), d = await kit(AVERY, 'Approved'), loc = d.locations[0];
  const p = { kind: 'focreate', f: { ...F.focreate.init(d), locationId: loc.id } }, b = F.focreate.request(p, d);
  assert.deepEqual(onOrder(d, b.lines), [['Summit camp kit', 2], ['Trailhead 2 tent', 2], ['Ember stove', 2], ['Fuel canister', 4], ['Trail guide', 1], ['Camp chair', 2], ['Merino tee', 1]]);
  assert.equal(F.focreate.missing(p, d, b), null);
  await act({ ...b, op: 'focreate.submit', confirm: true });
  const after = await read(d.order.Id), fo = after.fulfillment.find((x) => x.bundles?.length);
  assert.deepEqual([fo.bundles[0].units, fo.bundles[0].split], [2, false]);
  const main = fo.lines.find((x) => x.orderItemSummaryId === after.bundles[0].id);
  const c = { kind: 'focancel', f: { ...F.focancel.init(after, fo), reason: 'Other', qty: { [main.id]: '1' } } }, cb = F.focancel.request(c, after, fo);
  assert.deepEqual(onOrder(after, cb.lines), [['Summit camp kit', 1], ['Trailhead 2 tent', 1], ['Ember stove', 1], ['Fuel canister', 2], ['Camp chair', 1]]);
  assert.equal(F.focancel.missing({ ...c, f: { ...c.f, qty: { [main.id]: '3' } } }, after, F.focancel.request({ ...c, f: { ...c.f, qty: { [main.id]: '3' } } }, after, fo), fo), 'At most 2 of Summit camp kit are on this fulfillment order.');
  const m = F.fomove.init(after, fo);
  assert.equal(m.qty[main.id], '2', 'moving takes the whole bundle by default');
  assert.equal(Object.keys(m.qty).length, 2, 'the kit and the tee');
  await act({ ...cb, op: 'focancel.submit', confirm: true });
  assert.equal((await read(d.order.Id)).bundles[0].cancelable, 1);
});

test('Fulfil and Move send each item from its own location: a bundle all from one, a fulfillment order per location', async () => {
  const F = await FP(), { kit, act, read } = await setup(), d = await kit(AVERY, 'Approved'), K = id(d, 'Summit camp kit'), tee = id(d, 'Merino tee');
  const [a, b2] = d.locations, locName = (lid) => d.locations.find((l) => l.id === lid)?.name || null;
  const where = (b) => b.lines.map((x) => [d.lines.find((l) => l.id === x.id).name, locName(x.locationId)]);
  const p = { kind: 'focreate', f: { ...F.focreate.init(d), locs: { [tee]: b2.id } } };
  assert.equal(F.focreate.missing(p, d, F.focreate.request(p, d)), 'Choose where they ship from.', 'the kit has no location yet');
  p.f.locationId = a.id;
  const b = F.focreate.request(p, d);
  assert.deepEqual(where(b), [['Summit camp kit', a.name], ['Trailhead 2 tent', a.name], ['Ember stove', a.name], ['Fuel canister', a.name], ['Trail guide', a.name], ['Camp chair', a.name], ['Merino tee', b2.name]]);
  assert.equal(F.focreate.missing(p, d, b), null);
  const r = await act({ ...b, op: 'focreate.submit', confirm: true });
  assert.equal(r.fulfillmentOrderIds.length, 2, 'one fulfillment order per location');
  const after = await read(d.order.Id), made = after.fulfillment.filter((x) => r.fulfillmentOrderIds.includes(x.id));
  assert.deepEqual(made.map((x) => [x.location, x.lines.length]).sort(), [[a.name, 6], [b2.name, 1]].sort());
  // Moving the kit's fulfillment order: the tee's own pick goes elsewhere, the kit to where everything else goes.
  const fo = made.find((x) => x.bundles?.length), main = fo.lines.find((x) => x.orderItemSummaryId === K), to = d.locations.find((l) => l.name !== fo.location && l.id !== b2.id);
  const m = { kind: 'fomove', f: { ...F.fomove.init(after, fo), locationId: to.id } };
  const mb = F.fomove.request(m, after, fo);
  assert.ok(mb.lines.every((x) => x.locationId === to.id) && mb.lines.some((x) => x.id === main.id));
  const mr = await act({ ...mb, op: 'fomove.submit', confirm: true });
  assert.equal(mr.fulfillmentOrderIds.length, 1);
});

test('a reship sends each item from its own location: one reship per location', async () => {
  const F = await FP(), { read, act } = await setup(), d = await read('DOS000000000012'), fo = d.fulfillment.find((x) => x.id === 'DFO000000000003');
  const [bag, bottle] = ['Ridge 28L daypack', 'Insulated bottle 1L'].map((n) => fo.lines.find((x) => x.name === n)), [a, b2] = d.locations;
  const p = { kind: 'reship', f: { ...F.reship.init(d, fo), qty: { [bag.id]: '1', [bottle.id]: '1' }, locationId: a.id, locs: { [bottle.id]: b2.id } } };
  const b = F.reship.request(p, d, fo);
  assert.deepEqual(b.lines.map((x) => [d.lines.find((l) => l.id === x.id).name, d.locations.find((l) => l.id === x.locationId).name]), [['Ridge 28L daypack', a.name], ['Insulated bottle 1L', b2.name]]);
  assert.equal(F.reship.missing(p, d, b, fo), null);
  const none = { ...p, f: { ...p.f, locationId: '' } };
  assert.equal(F.reship.missing(none, d, F.reship.request(none, d, fo), fo), 'Choose where it ships from.', 'the daypack has nowhere to ship from');
  const r = await act({ ...b, op: 'reship.submit', confirm: true });
  assert.equal(r.fulfillmentOrderIds.length, 2);
  const made = (await read(d.order.Id)).fulfillment.filter((x) => r.fulfillmentOrderIds.includes(x.id));
  assert.deepEqual(made.map((x) => x.location).sort(), [a.name, b2.name].sort());
});

test('a reship sends a shipped bundle whole', async () => {
  const F = await FP(), { kit } = await setup(), d = await kit(AVERY, 'Fulfilled'), fo = d.fulfillment.find((x) => x.closed), main = fo.lines.find((x) => x.orderItemSummaryId === d.bundles[0].id);
  assert.ok(F.reship.can(d, fo));
  const p = { kind: 'reship', f: { ...F.reship.init(d, fo), qty: { [main.id]: '1' }, locationId: d.locations[0].id } }, b = F.reship.request(p, d, fo);
  assert.deepEqual(onOrder(d, b.lines), [['Summit camp kit', 1], ['Trailhead 2 tent', 1], ['Ember stove', 1], ['Fuel canister', 2], ['Trail guide', 1], ['Camp chair', 1]]);
  assert.equal(F.reship.missing(p, d, b, fo), null);
});

test('a return order is received, and lowered, by whole bundles', async () => {
  const { kit, act, read, demo } = await setup(), d = await kit(AVERY, 'Fulfilled'), K = id(d, 'Summit camp kit');
  const rb = RETURN_PANELS.rma.request({ kind: 'rma', f: { ...RETURN_PANELS.rma.init(d), reason: 'Defective', qty: { [K]: '1' } } }, d);
  const made = await act({ ...rb, op: 'rma.submit', confirm: true }), after = await read(d.order.Id), ro = after.returns.find((x) => x.id === made.returnOrderId);
  assert.deepEqual(ro.bundles.map((u) => [u.units, u.split]), [[1, false]]);
  const main = ro.lines.find((x) => x.orderItemSummaryId === K), x = RETURN_PANELS.receive;
  const p = { kind: 'receive', f: { ...x.init(after, ro), qty: { [main.id]: '1' } } }, b = x.request(p, after, ro);
  assert.deepEqual(onOrder(after, b.lines), [['Summit camp kit', 1], ['Trailhead 2 tent', 1], ['Ember stove', 1], ['Fuel canister', 2], ['Trail guide', 1], ['Camp chair', 1]]);
  assert.equal(x.missing(p, after, b, ro), null);
  const rec = await demo.route(`/api/cs/record/ReturnOrder/${ro.id}`);
  assert.equal(rec.edit.bundles.length, 1);
  const { RECORD_ACTIONS } = await import("../../../public/service-center/record-actions.js"), y = RECORD_ACTIONS.ReturnOrder.roexpected;
  assert.equal(y.can(rec), false, 'one kit can’t go lower');
});

test('Edit offers a new discount or tax only where the gate takes one', async () => {
  const { canAddMoney } = await import("../../../public/service-center/edit-extras.js");
  const { kit } = await setup(), d = await kit(AVERY, 'Approved'), line = (name) => d.lines.find((l) => l.name === name);
  assert.deepEqual(['Summit camp kit', 'Trailhead 2 tent', 'Camp chair', 'Merino tee'].map((n) => [n, canAddMoney(d, line(n), 'discount'), canAddMoney(d, line(n), 'tax')]),
    [['Summit camp kit', false, true], ['Trailhead 2 tent', false, false], ['Camp chair', false, true], ['Merino tee', true, true]]);
  const sam = await kit(SAM, 'Waiting to Fulfill');
  assert.equal(canAddMoney(sam, sam.lines.find((l) => l.name === 'Trek day kit'), 'discount'), true, 'its one priced line takes it');
});

// An added bundle in Edit says what comes with it, as New order does, so the person sees its parts before the preview.
test('Edit’s added bundle says what comes with it', async () => {
  const { addedNote } = await import("../../../public/service-center/change.js"), { comesWith } = await import("../../../public/service-center/bundle-kit.js");
  const parts = [{ name: 'Alpine Energy Post Eco Pod, Chai', quantity: 1 }, { name: 'Alpine Energy During Eco Pod, Tart Cherry', quantity: 2 }];
  assert.equal(comesWith(parts), 'Each comes with 1 Alpine Energy Post Eco Pod, Chai, 2 Alpine Energy During Eco Pod, Tart Cherry.');
  assert.equal(comesWith([]), null);
  assert.equal(addedNote({ bundle: true, parts }), comesWith(parts));
  assert.equal(addedNote({ bundle: true, parts: null }), 'Getting what comes with it…');
  assert.equal(addedNote({ bundle: true, parts: [], partsError: 'Kit has no parts in the catalog to add with it.' }), 'Kit has no parts in the catalog to add with it.');
  assert.equal(addedNote({ name: 'Merino tee' }), null);
});
