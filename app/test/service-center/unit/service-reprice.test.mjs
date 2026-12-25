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
// Repricing through the store (panel-kit.js priceInStore), shared by Edit and Swap: a Lightning store prices a copy of the
// order brought to the new quantities; a B2C Commerce store, which won't take a copied order, prices a cart built from the
// lines. A price counts only where the store's cart holds the quantity asked for.
// Edit's "Reprice in store" (service/change.js, service/ship-tos.js askShips) asks by itself: choosing it prices the whole
// order, and so does every change after it, a moment after it stops; with one ship-to that cart goes through the checkout at
// its address, and every cart is deleted once read. While it's asked again, no store price from the cart before shows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from "../../support/fake-dom.mjs";
import { S, hooks, money } from "../../../public/service-center/ui.js";
import { priceInStore, intOr, storeLinePrice } from "../../../public/service-center/panel-kit.js";
import { changeLineTotal } from "../../../public/shared/data/om-rules.js";
import { fast, slow, counted, until, answered, idle } from "../../support/store-asks.mjs";

const dom = installDom();
const { renderWork, openPanel, closePanel, panelRequest, panelMissing, availableActions } = await import("../../../public/service-center/order.js");
const { createDemo } = await import("../../../public/service-center/demo.js");
fast();

const order = (type) => ({ order: { Id: '1Os000000000000001', AccountId: '001000000000000001' }, store: { id: '0ZE000000000000001', type },
  lines: [{ id: 'L1', productId: 'P1', qty: 2 }, { id: 'L2', productId: 'P2', qty: 1 }, { id: 'L3', productId: 'P3', qty: 0 }] });
const item = (Id, Product2Id, Quantity, unit) => ({ Id, Product2Id, Quantity, ListPrice: unit + 1, UnitAdjustedPrice: unit, TotalPriceAfterAllAdjustments: unit * Quantity });
function fakeOrg(answer) {
  const sent = [];
  hooks.j = async (url, opts) => { const b = opts?.body ? JSON.parse(opts.body) : null; sent.push(b ? { op: b.op, ...b } : { get: url }); return answer(url, b); };
  return sent;
}

test('a B2C Commerce order is priced in a cart built from its lines, at the quantities asked for', async () => {
  const sent = fakeOrg((url, b) => (b?.op === 'cart.build' ? { cartId: 'C1', failed: [] } : { items: [item('i1', 'P1', 1, 10), item('i2', 'P2', 1, 5), item('i3', 'P9', 2, 7)], pricing: null }));
  const r = await priceInStore(order('B2CE'), { qty: { L1: 1 }, add: [{ productId: 'P9', quantity: 2 }] });
  assert.deepEqual(sent[0].lines, [{ productId: 'P1', quantity: 1 }, { productId: 'P2', quantity: 1 }, { productId: 'P9', quantity: 2 }], 'a line at 0 stays out');
  assert.ok(!sent.some((x) => x.op === 'reprice.start'), 'no copied order: B2C Commerce refuses one');
  assert.deepEqual(r.prices.L1, { unit: 10, amount: 10, list: 11, sales: 10, subtotal: 10, off: 0, promos: [], tax: null, item: 'i1' }, 'an untaxed cart gives no tax, not $0');
  assert.deepEqual(r.prices['new:P9'], { unit: 7, amount: 14, list: 8, sales: 7, subtotal: 14, off: 0, promos: [], tax: null, item: 'i3' });
  assert.equal(r.taxed, false);
  assert.deepEqual(r.mismatch, []);
});

test('repricing uses the order currency and refuses an incompatible store quote', async () => {
  const d = order('B2CE');
  d.order.CurrencyIsoCode = 'EUR';
  let currency = 'EUR';
  const sent = fakeOrg((url, b) => b?.op === 'cart.build' ? { cartId: 'C1' } : b ? {} : {
    cart: { CurrencyIsoCode: currency }, items: [item('i1', 'P1', 2, 10), item('i2', 'P2', 1, 5)] });
  assert.equal((await priceInStore(d)).prices.L1.amount, 20);
  assert.equal(sent[0].currencyIsoCode, 'EUR');

  for (const actual of ['USD', null]) {
    currency = actual;
    await assert.rejects(priceInStore(d), /order currency \(EUR\)/);
    assert.equal(sent.at(-1).op, 'cart.discard');
  }
  const before = sent.length;
  for (const code of ['JPY', 'KWD']) {
    d.order.CurrencyIsoCode = code;
    await assert.rejects(priceInStore(d), /currency with two decimal places/);
  }
  assert.equal(sent.length, before, 'unsupported precision does not create a cart');
});

// A demo org, 2026-10-27: a Correct Alpine WebStore cart built from 00035607's line had no tax ($0) until the store's pricing
// run (priceCart), and then $1.03 at 5%, the line's own. Without that run Edit and Swap never get the store's tax.
test('a cart built from the lines goes through the store’s pricing run, which is what taxes it', async () => {
  const sent = fakeOrg((url, b) => (b?.op === 'cart.build' ? { cartId: 'C1', failed: [] } : b?.op === 'cart.price' ? { pricingOp: 'op1' }
    : url.includes('op=op1') ? { items: [item('i1', 'P1', 2, 10), item('i2', 'P2', 1, 5)], breakdown: { lines: [{ id: 'i1', tax: [{ rate: 0.05, amount: 1 }] }, { id: 'i2', tax: [{ rate: 0.05, amount: 0.25 }] }] }, pricing: { status: 'Complete' } }
      : { items: [item('i1', 'P1', 2, 10), item('i2', 'P2', 1, 5)], breakdown: { lines: [{ id: 'i1', tax: [] }, { id: 'i2', tax: [] }] }, pricing: null }));
  const r = await priceInStore(order('B2CE'), {});
  assert.deepEqual(sent.filter((x) => x.op).map((x) => [x.op, x.cartId ?? null]), [['cart.build', null], ['cart.price', 'C1']]);
  assert.ok(sent.some((x) => x.get?.includes('/api/cs/cart/C1?op=op1')), 'the cart is read once its pricing run is done');
  assert.equal(r.taxed, true);
  assert.deepEqual([r.prices.L1.tax, r.prices.L2.tax], [1, 0.25]);
});

test('each price carries the store’s promotions and tax on its item, shared out as the price is', async () => {
  const lines = (...xs) => xs.map(([id, tax, partOf, promotions = [], orderShare = []]) => ({ id, ...(partOf && { partOf }), promotions, orderShare, tax: tax == null ? [] : [{ rate: 8.25, amount: tax }] }));
  fakeOrg((url, b) => (b?.op === 'cart.build' ? { cartId: 'C1', failed: [] } : {
    items: [item('i1', 'P1', 3, 10), item('i2', 'P2', 1, 5), { ...item('i9', 'P9', 1, 40), SalesPrice: 45, TotalPrice: 45 }, { ...item('i10', 'P10', 1, 0), ParentCartItemId: 'i9' }],
    breakdown: { lines: lines(['i1', 2.48], ['i2', null], ['i9', 3.3, null, [{ name: 'Fall sale', amount: -4 }], [{ name: '$10 off', amount: -1 }]], ['i10', 0.5, 'i9']) } }));
  // Edit's "Add more": one cart item holds the line's 2 and the 1 added, and its tax is shared 2 : 1.
  const r = await priceInStore(order('B2CE'), { add: [{ productId: 'P1', quantity: 1 }, { productId: 'P9', quantity: 1 }] });
  assert.deepEqual([r.prices.L1.tax, r.prices['new:P1'].tax], [1.65, 0.83]);
  assert.equal(r.prices.L2.tax, 0, 'an item the taxed cart has no tax on is untaxed');
  assert.equal(r.prices['new:P9'].tax, 3.3, 'its own tax: a bundle’s parts are on lines of their own');
  assert.equal(r.taxed, true);
  const { sales, subtotal, off, promos, amount } = r.prices['new:P9'];
  assert.deepEqual({ sales, subtotal, off, promos, amount }, { sales: 45, subtotal: 45, off: 5, promos: [{ name: 'Fall sale', amount: 4 }, { name: '$10 off', amount: 1 }], amount: 40 },
    'before promotions, and each promotion as an amount off: its own and its share of the order’s');
});

test('a basket that comes back holding more than was added gives no price for that line', async () => {
  fakeOrg((url, b) => (b?.op === 'cart.build' ? { cartId: 'C1', failed: [] } : { items: [item('i1', 'P1', 4, 10), item('i2', 'P2', 1, 5)] }));
  const r = await priceInStore(order('B2CE'), {});
  assert.deepEqual(r.mismatch, ['L1']);
  assert.equal(r.prices.L1, undefined);
  assert.ok(r.prices.L2);
});

test('one cart item shared across three rows retains every cent of price, promotions and tax', async () => {
  const d = order('B2CE');
  d.lines = [{ id: 'L1', productId: 'P1', qty: 1 }, { id: 'L2', productId: 'P1', qty: 1 }];
  fakeOrg((url, b) => b?.op === 'cart.build' ? { cartId: 'C1' } : {
    items: [{ ...item('i1', 'P1', 3, 3.33), TotalPriceAfterAllAdjustments: 10, TotalPrice: 11 }],
    breakdown: { lines: [{ id: 'i1', tax: [{ amount: 1 }], promotions: [{ name: 'Sale', amount: -1 }] }] },
  });
  const { prices, mismatch } = await priceInStore(d, { add: [{ productId: 'P1', quantity: 1 }] });
  assert.deepEqual(mismatch, []);
  const rows = Object.values(prices);
  assert.deepEqual(rows.map((x) => changeLineTotal(1, x.unit, x.amount)), [3.33, 3.34, 3.33]);
  const cents = (field) => rows.reduce((sum, x) => sum + Math.round(100 * field(x)), 0);
  assert.equal(cents((x) => changeLineTotal(1, x.sales, x.subtotal)), 1100);
  assert.equal(cents((x) => x.tax), 100);
  assert.equal(cents((x) => x.promos[0].amount), 100);
  assert.ok(rows.every((x) => x.off === x.promos[0].amount));
});

test('Edit and Swap preserve store line totals when the net and gross unit prices differ from the quoted units', async () => {
  fakeOrg((url, b) => b?.op === 'cart.build' ? { cartId: 'C1', failed: [] } : { items: [
    { ...item('i1', 'P1', 2, 5), TotalPriceAfterAllAdjustments: 9.90, SalesPrice: 6, TotalPrice: 11.50 },
    { ...item('i2', 'P2', 3, 3.33), TotalPriceAfterAllAdjustments: 10, SalesPrice: 3.33, TotalPrice: 10 },
  ] });
  const r = await priceInStore(order('B2CE'), { qty: { L2: 3 } });
  const { L1: exact, L2: fractional } = r.prices;
  assert.equal(changeLineTotal(2, exact.unit, exact.amount), 9.90);
  assert.equal(changeLineTotal(2, exact.sales, exact.subtotal), 11.50);
  assert.equal(exact.off, 1.60);
  assert.equal(fractional.amount, 10);
  for (const value of [fractional.amount, fractional.subtotal]) {
    const line = storeLinePrice(value, 3);
    assert.equal(changeLineTotal(3, line.unitPrice, line.lineAmount), 10.02);
    assert.equal(line.rounding, 0.02);
  }
});

test('a Lightning order is copied into a cart, brought to the new quantities, and the added product priced there', async () => {
  let reads = 0;
  const sent = fakeOrg((url, b) => {
    if (b?.op === 'cart.discard') return { deleted: true };
    if (b?.op === 'reprice.start') return { cartId: 'C2', pricingOp: 'op1' };
    if (b?.op === 'cart.update') return { failed: [], pricingOp: 'op2' };
    reads++;
    return reads === 1 ? { items: [item('i1', 'P1', 2, 10), item('i2', 'P2', 1, 5)], pricing: { status: 'Complete' } }
      : { items: [item('i1', 'P1', 1, 10), item('i2', 'P2', 1, 5), item('i9', 'P9', 1, 12)], pricing: { status: 'Complete' } };
  });
  const r = await priceInStore(order('B2C'), { old: 'C0', qty: { L1: 1 }, add: [{ productId: 'P9', quantity: 1 }] });
  assert.deepEqual(sent.filter((x) => x.op).map((x) => x.op), ['cart.discard', 'reprice.start', 'cart.update'], 'the previous cart goes first');
  const u = sent.find((x) => x.op === 'cart.update');
  assert.deepEqual([u.items, u.add], [[{ cartItemId: 'i1', quantity: 1 }], [{ productId: 'P9', quantity: 1 }]]);
  assert.deepEqual([r.id, r.prices['new:P9'].unit, r.prices.L1.amount], ['C2', 12, 10]);
});

test('a Lightning store that won’t copy the order prices a cart built from its lines instead', async () => {
  const sent = fakeOrg((url, b) => {
    if (b?.op === 'reprice.start') throw Object.assign(new Error("Couldn't copy the order into a cart: You can’t buy for account Test General."), { status: 422 });
    return b?.op === 'cart.build' ? { cartId: 'C3', failed: [] } : { items: [item('i1', 'P1', 2, 10), item('i2', 'P2', 1, 5)] };
  });
  const r = await priceInStore(order('B2C'), {});
  assert.deepEqual(sent.filter((x) => x.op).map((x) => x.op), ['reprice.start', 'cart.build', 'cart.price'], 'built from the lines, then priced by the store');
  assert.deepEqual([r.id, r.how, r.prices.L1.amount], ['C3', 'lines', 20]);
});

test('any other refusal to copy the order is the agent’s to see', async () => {
  fakeOrg((url, b) => { if (b?.op === 'reprice.start') throw new Error('The store is down'); return {}; });
  await assert.rejects(priceInStore(order('B2C'), {}), /store is down/);
});

test('a taxed cart gives each line the store’s tax, and an item it didn’t tax $0; one item shared out shares its tax', async () => {
  fakeOrg((url, b) => (b?.op === 'cart.build' ? { cartId: 'C1', failed: [] } : { items: [item('i1', 'P1', 3, 10), item('i2', 'P2', 1, 5)], pricing: null,
    breakdown: { lines: [{ id: 'i1', tax: [{ rate: 0.0825, amount: 2.4 }, { rate: 0.01, amount: 0.3 }] }, { id: 'i2', tax: [] }] } }));
  // P1 twice: the order's line (2) and an Add more of it (1), which the store holds as one item of 3.
  const d = order('B2CE');
  const r = await priceInStore(d, { add: [{ productId: 'P1', quantity: 1 }] });
  assert.equal(r.taxed, true);
  assert.deepEqual([r.prices.L1.tax, r.prices['new:P1'].tax, r.prices.L2.tax], [1.8, 0.9, 0], 'its rates added up, and shared by quantity');
});

// ---------- Edit's "Reprice in store", on the sample org ----------
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const drawn = () => { const el = dom.root(); renderWork(el); return el.all(); };
// A change, the draw that asks the store, and the wait until it has answered.
const settle = async () => { const p = S.panel; drawn(); await idle(p); drawn(); };
const button = (text) => drawn().find((e) => e.tagName === 'BUTTON' && e.textContent.trim() === text);
const pricing = (b) => b.op === 'reprice.start' || b.op === 'cart.build';
// Edit open on Avery's first sample order from the Lightning store with a line of 2 (no bundle), its reason set. Every
// action is recorded as it goes through hooks.j (`ops`); `open` is the carts the store has made and not yet deleted. `slow`
// holds an op's answer, in ms.
async function editing({ slow = {} } = {}) {
  const demo = createDemo({ latency: false }), ops = [], open = new Set();
  hooks.j = counted(async (url, opts) => {
    const b = opts?.method === 'POST' ? JSON.parse(opts.body) : null;
    if (b) ops.push(b);
    if (b && slow[b.op]) await wait(slow[b.op]);
    const r = await demo.route(url, opts);
    if (b && pricing(b) && r.cartId) open.add(r.cartId);
    if (b?.op === 'cart.discard') open.delete(b.cartId);
    return r;
  });
  Object.assign(hooks, { render: () => {}, go: () => {}, inOrg: false, apiAccess: false });
  const svc = await demo.route('/api/service/customer/DACC00000000001');
  S.cust = { id: 'DACC00000000001', svc, err: {} };
  for (const o of svc.orders) {
    const d = await demo.route(`/api/cs/order/${o.Id}`), two = d.lines.find((l) => l.editable && l.qty > 1 && !l.bundleId);
    if (d.store?.type !== 'B2C' || !d.can.reprice || !availableActions(d).order.includes('edit') || d.bundles.length || !two) continue;
    S.order = { id: d.order.Id, data: d, error: null }; S.panel = null; openPanel('edit');
    S.panel.f.reason = d.reasons[0];
    return { demo, d, p: S.panel, two, ops, open };
  }
  throw new Error('no sample order to reprice');
}
// What the store's price cart stands for (change.js cartKey): each line's quantity asked for, and the products added.
const keyOf = (p, d) => JSON.stringify([d.lines.filter((l) => l.editable).map((l) => intOr(p.f.qty[l.id], l.qty)), p.f.add.map((a) => [a.productId, intOr(a.quantity, 0)])]);
const done = () => { closePanel(); S.order = null; };

test('Reprice in store asks again by itself after a change', async () => {
  const { d, p, two, ops } = await editing();
  button('Reprice through cart').listeners.click[0]();
  await settle();
  assert.ok(p.cart?.prices, 'choosing it prices the order, with nothing else pressed');
  assert.equal(p.cart.key, keyOf(p, d));
  assert.equal(panelMissing(p, d, panelRequest(p, d)), null, 'the store’s prices are the change');
  p.f.qty[two.id] = String(two.qty - 1);
  assert.equal(panelMissing(p, d, panelRequest(p, d)), 'The store is pricing the change again.');
  await settle();
  assert.equal(p.cart.key, keyOf(p, d), 'priced again for the new quantity, with no button pressed');
  assert.equal(ops.filter(pricing).length, 2, 'one pricing for each');
  assert.equal(panelMissing(p, d, panelRequest(p, d)), null);
  assert.equal(button('Reprice again')?.dataset.key, 'reprice', 'the button stays, to ask everything again');
  done();
});

test('one ship-to: one cart, checked out at its address, then deleted', async () => {
  const { demo, d, p, ops, open } = await editing(), g = d.groups[0];
  button('Reprice through cart').listeners.click[0]();
  await settle();
  const id = p.cart.id;
  assert.ok(id && p.cart.prices);
  assert.equal(ops.filter(pricing).length, 1, `one pricing: ${ops.map((b) => b.op).join(', ')}`);
  assert.deepEqual(ops.filter((b) => b.op === 'checkout.start').map((b) => b.cartId), [id], 'one checkout, on the price cart itself');
  assert.equal(ops.find((b) => b.op === 'checkout.update' && b.address)?.address.street, g.street, 'at the ship-to’s address');
  assert.deepEqual(ops.filter((b) => b.op === 'cart.discard').map((b) => b.cartId), [id], 'and its delete');
  assert.ok(!ops.some((b) => /^checkout\.(pay|place)$/.test(b.op)), 'nothing is paid or placed');
  assert.equal(p.cart.gone, true);
  assert.deepEqual([...open], []);
  await assert.rejects(demo.route(`/api/cs/cart/${id}`), (e) => e.code === 404);
  assert.equal(p.checkouts[g.id].rates.taxed, true, 'its checkout is the ship-to’s');
  done();
});

test('while it’s asking again, the old store prices aren’t shown', async () => {
  const { d, p, two } = await editing();
  button('Reprice through cart').listeners.click[0]();
  await settle();
  const l = d.lines.find((x) => x.editable && Math.abs(p.cart.prices[x.id].unit - x.unitPrice) >= 0.005), old = money(p.cart.prices[l.id].unit);
  assert.ok(l, 'the store prices one of the lines differently from the order');
  const priceCell = () => drawn().find((e) => e.tagName === 'TR' && !e.classList.contains('esub') && e.children[0]?.textContent.includes(l.name)).children[2];
  assert.ok(priceCell().textContent.includes(old), 'its store price, once priced');
  p.f.qty[two.id] = String(two.qty - 1);
  const cell = priceCell();
  assert.ok(!cell.textContent.includes(old), `no store price from the cart before: ${cell.textContent}`);
  assert.ok(cell.textContent.includes(money(l.unitPrice)) || cell.all().some((e) => e.classList.contains('pricing-sk')), 'the kept price, or the price to come');
  await settle();
  assert.equal(p.cart.key, keyOf(p, d));
  done();
});

test('Reprice again asks the store about everything again, now', async () => {
  const { d, p, ops } = await editing();
  button('Reprice through cart').listeners.click[0]();
  await settle();
  const first = p.cart.id, checkouts = ops.filter((b) => b.op === 'checkout.start').length;
  button('Reprice again').listeners.click[0]();
  await idle(p);
  assert.notEqual(p.cart.id, first, 'a new price cart');
  assert.equal(ops.filter(pricing).length, 2);
  assert.equal(ops.filter((b) => b.op === 'checkout.start').length, checkouts + 1, 'and the ship-to’s checkout again');
  assert.equal(panelMissing(p, d, panelRequest(p, d)), null);
  done();
});

test('a panel closed while the order is priced leaves no cart', async () => {
  const { p, ops, open } = await editing({ slow: { 'reprice.start': 300 } });
  button('Reprice through cart').listeners.click[0]();
  await until(() => ops.some((b) => b.op === 'reprice.start'), 'the pricing');
  assert.ok(ops.some((b) => b.op === 'reprice.start'), 'the pricing is out');
  closePanel();
  await idle(p);
  assert.deepEqual([...open], [], `its cart is deleted once it answers: ${ops.map((b) => b.op).join(', ')}`);
  assert.ok(!ops.some((b) => b.op === 'checkout.start'), 'and nothing is checked out for it');
  S.order = null;
});

// At the page's own wait, which outlasts the pricing that's out: it answers before the change is priced.
test('a change while the order is priced drops that answer and prices it again', () => slow(async () => {
  const { d, p, two, ops, open } = await editing({ slow: { 'reprice.start': 300 } });
  button('Reprice through cart').listeners.click[0]();
  await until(() => ops.some((b) => b.op === 'reprice.start'), 'the pricing');
  p.f.qty[two.id] = String(two.qty - 1);
  drawn();
  await answered();
  const first = p.cart?.id;
  assert.ok(first && ops.some((b) => b.op === 'cart.discard' && b.cartId === first), 'the cart priced for the edit before the change is deleted as soon as it answers');
  assert.equal(panelMissing(p, d, panelRequest(p, d)), 'The store is pricing the change again.', 'and its prices aren’t the edit’s');
  await settle(); await idle(p); drawn();
  assert.equal(p.cart.key, keyOf(p, d), 'priced again for the change');
  assert.ok(p.cart.id !== first);
  assert.equal(ops.filter(pricing).length, 2);
  assert.ok(!ops.some((b) => b.op === 'checkout.start' && b.cartId === first), 'nothing checked out on the cart before the change');
  assert.equal(panelMissing(p, d, panelRequest(p, d)), null);
  done();
  await idle(p);
  assert.deepEqual([...open], []);
}));
