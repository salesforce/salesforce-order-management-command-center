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
// A swap moves tax and discounts with each item (exchange.js swapOf): a change order leaves a line's tax lines and discounts
// as they are and gives a new line none, so the swap lowers the item's own by its share and gives the replacement its own:
// the store's promotions and tax where the store priced it, else the item's discounts and its tax rate, and whatever's typed
// over them. Priced, previewed and submitted through the sample org.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from "../../support/fake-dom.mjs";

const dom = installDom();
const { S, hooks, money, r2 } = await import("../../../public/service-center/ui.js");
const { taxAt } = await import("../../../public/service-center/edit-tax.js");
const { EXCHANGE_PANELS } = await import("../../../public/service-center/exchange.js");
const { createDemo } = await import("../../../public/service-center/demo.js");

const x = EXCHANGE_PANELS.swap, SAM = 'DACC00000000003', SOCKS = 'DP0040000000000'; // Trek socks 3-pack: $24, 20% off at the store
const text = (v) => (typeof v === 'string' ? v : Array.isArray(v) ? v.map(text).join('') : v.textContent);
const rowsOf = (rows) => Object.fromEntries(rows.map(([k, v]) => [k, text(v)]));

// Sam's unshipped order, with $6 off its 3 Merino tees, and a swap of one of them for socks.
async function setup(pricing) {
  const demo = createDemo({ latency: false }), act = (b) => demo.route('/api/cs/action', { method: 'POST', body: JSON.stringify(b) });
  hooks.j = (url, opts) => demo.route(url, opts);
  hooks.render = () => {};
  const read = async () => { for (const o of (await demo.route(`/api/service/customer/${SAM}`)).orders) { const d = await demo.route(`/api/cs/order/${o.Id}`); if (d.lines.some((l) => l.name === 'Merino tee' && l.editable && l.qty === 3)) return d; } };
  let d = await read();
  const tee = d.lines.find((l) => l.name === 'Merino tee');
  await act({ op: 'adjust.submit', orderSummaryId: d.order.Id, reason: d.reasons[0], kind: 'amount', withTax: false, lines: [{ id: tee.id, value: 6 }], confirm: true });
  d = await demo.route(`/api/cs/order/${d.order.Id}`);
  const l = d.lines.find((y) => y.id === tee.id);
  const p = { kind: 'swap', f: { ...x.init(d), reason: d.reasons[0], lineId: l.id, qty: '1', add: { productId: SOCKS, name: 'Trek socks 3-pack' }, price: String(l.unitPrice), pricing } };
  S.panel = p; S.order = { id: d.order.Id, data: d };
  return { demo, act, d, l, p, read: () => demo.route(`/api/cs/order/${d.order.Id}`) };
}
const priceIt = async (d, p) => x.controls(null, d, p).flat(Infinity).find((e) => e?.tagName === 'BUTTON' && /^Price it (in the store|again)$/.test(e.textContent)).listeners.click[0]();

test('at the order’s price, the item’s discount moves to the replacement and its tax carries at its rate', async () => {
  const { act, d, l, p, read } = await setup('inline');
  assert.deepEqual(l.adjustments.map((a) => a.amount), [-6], 'the tees have $6 off');
  const b = x.request(p, d), tax = l.taxLines[0];
  assert.equal(x.missing(p, d, b), null);
  assert.deepEqual(b.adjustments, [{ id: l.adjustments[0].id, amount: 4 }], 'a third of the $6 comes off with one of three');
  assert.deepEqual(b.taxes, [{ id: tax.id, amount: r2((tax.amount * 2) / 3) }]);
  const taken = r2(tax.amount - b.taxes[0].amount);
  assert.deepEqual(b.add.adjustments, [{ name: 'Price adjustment', amount: 2 }], 'the same $2 goes on the replacement, by its name');
  assert.deepEqual([b.add.unitPrice, b.add.lineAmount], [48, 48], 'the price before discounts');
  assert.deepEqual(b.add.tax, { name: 'Sales tax', amount: taken, rate: tax.rate }, 'the same price and discount: the same tax, at the item’s rate');
  const pv = await act(b);
  assert.equal(Math.abs(pv.preview.grandTotal), 0, 'nothing changes but the item');
  await act({ ...b, op: 'swap.submit', confirm: true });
  const after = await read(), tee = after.lines.find((y) => y.id === l.id), socks = after.lines.find((y) => y.productId === SOCKS);
  assert.deepEqual([tee.qty, tee.adjustments.map((a) => a.amount), r2(tee.tax)], [2, [-4], b.taxes[0].amount]);
  assert.deepEqual([socks.adjustments.map((a) => a.amount), r2(socks.tax)], [[-2], taken]);
  // The sample org rounds its order's tax once over the order, not line by line: a cent either way.
  assert.ok(Math.abs(Number(after.order.GrandTotalAmount) - Number(d.order.GrandTotalAmount)) < 0.015, 'the customer pays what they did');
});

test('at the store’s price, the replacement takes the store’s promotions and tax, each in line with it', async () => {
  const { act, d, l, p } = await setup('cart');
  await priceIt(d, p);
  const cp = p.cart.prices[`new:${SOCKS}`], b = x.request(p, d);
  assert.equal(x.missing(p, d, b), null);
  assert.ok(cp.tax > 0 && cp.promos.length, 'the store taxed it, and its promotions say what they are');
  assert.deepEqual([b.add.unitPrice, b.add.lineAmount], [cp.sales, cp.subtotal], 'its price before the promotions');
  assert.deepEqual(b.add.adjustments, cp.promos, 'each promotion a discount of its own');
  assert.deepEqual(b.add.tax, { name: 'Sales tax', amount: cp.tax }, 'the store’s tax');
  const pv = await act(b), off = r2(l.taxLines[0].amount - b.taxes[0].amount);
  assert.equal(r2(-pv.preview.tax), r2(cp.tax - off), 'the order’s tax moves by the replacement’s less what came off');
  const rows = rowsOf(x.money(d, p, pv, null, b));
  assert.equal(rows.Tax, `${money(off)} comes off with Merino tee, and ${money(cp.tax)} goes on Trek socks 3-pack.`);
  assert.equal(rows.Discounts, `${money(2)} comes off with Merino tee, and ${money(cp.off)} goes on Trek socks 3-pack.`);
  assert.ok(!Object.values(rows).some((v) => /type a line’s tax in its row/.test(v)), 'Edit’s “tax unchanged” row gives way');
});

test('a typed discount and tax go as typed, and pricing it again takes the store’s back', async () => {
  const { d, p } = await setup('cart');
  await priceIt(d, p);
  Object.assign(p.f, { disc: '5', tax: '1.50' });
  const b = x.request(p, d);
  assert.deepEqual([b.add.adjustments, b.add.tax], [[{ name: p.cart.prices[`new:${SOCKS}`].promos.map((y) => y.name).join('; '), amount: 5 }], { name: 'Sales tax', amount: 1.5 }]);
  for (const [f, want] of [[{ disc: '' }, /discount, or 0/], [{ disc: '999' }, /at most/], [{ tax: '' }, /tax, or 0/]]) {
    const q = { ...p, f: { ...p.f, ...f } };
    assert.match(x.missing(q, d, x.request(q, d)), want);
  }
  await priceIt(d, p);
  assert.deepEqual([p.f.disc, p.f.tax], [null, null]);
});

test('each row shows its price, discounts, tax and total, and the replacement’s two can be typed over', async () => {
  const { d, p } = await setup('cart');
  await priceIt(d, p);
  const table = x.table(d, p), heads = table.all().filter((e) => e.tagName === 'TH').map((e) => e.textContent);
  assert.deepEqual(heads, ['', 'Product', 'Qty', 'Unit price', 'Discounts', 'Tax', 'Total']);
  const fields = table.all().filter((e) => e.tagName === 'INPUT').map((e) => e.getAttribute('aria-label'));
  assert.deepEqual(fields, ['Discount on Trek socks 3-pack', 'Tax on Trek socks 3-pack']);
  assert.match(table.textContent, /The store’s tax/);
  dom.root().append(table);
});

test('the swapped item’s tax shows its rate, and several tax lines open into a row each; the replacement shows the rate it follows', async () => {
  const { d, l, p } = await setup('inline');
  const cell = (table, i) => table.all().filter((e) => e.tagName === 'TR')[i].all().filter((e) => e.tagName === 'TD');
  const subs = (table) => table.all().filter((e) => e.tagName === 'TR' && /esub/.test(e.className)).length;
  let table = x.table(d, p);
  assert.match(cell(table, 1)[5].textContent, /8\.25%/, 'the swapped item’s cell');
  assert.match(cell(table, 2)[5].textContent, /8\.25%/, 'the replacement’s tax follows the item’s rate');
  assert.ok(!table.all().some((e) => e.tagName === 'BUTTON' && /tax lines/.test(e.textContent)), 'one tax line: no button');
  l.taxLines.push({ id: 'TL2', name: 'City tax', type: 'Estimated', rate: 1, amount: 0.4 });
  table = x.table(d, p);
  const btn = table.all().find((e) => e.tagName === 'BUTTON' && /2 tax lines/.test(e.textContent));
  assert.ok(btn, 'the button says how many');
  assert.equal(btn.getAttribute('aria-expanded'), 'false');
  assert.equal(subs(table), 0);
  btn.listeners.click[0]();
  table = x.table(d, p);
  assert.equal(table.all().find((e) => e.tagName === 'BUTTON' && /2 tax lines/.test(e.textContent)).getAttribute('aria-expanded'), 'true');
  assert.equal(subs(table), 2, 'a row per tax line');
});

test('a replacement taxed by the store shows the rate its tax comes to', async () => {
  const { d, p } = await setup('cart');
  await priceIt(d, p);
  const cp = p.cart.prices[`new:${SOCKS}`], table = x.table(d, p);
  const want = `${(Math.round((cp.tax / (cp.subtotal - cp.off)) * 10000) / 100).toFixed(2)}%`;
  assert.ok(table.all().filter((e) => e.tagName === 'TR')[2].all().filter((e) => e.tagName === 'TD')[5].textContent.includes(want), want);
});

// ---------- a Lightning store's cart is untaxed until checkout: Swap asks the checkout, at the swapped line's ship-to ----------
// The copy of the order the store reprices is taxed already, so these run where it can't be made (the lines cart is untaxed).
const ADDR = (state, city, postalCode) => ({ name: 'Sam Rivera', street: '1 Main St', city, state, postalCode, country: 'US' });
async function untaxed(state, fail = null) {
  const s = await setup('cart'), ops = [], urls = [];
  if (state) {
    const g = s.d.groups[0];
    await s.act({ op: 'change.submit', orderSummaryId: s.d.order.Id, reason: s.d.reasons[0], groups: [{ id: g.id, address: state === 'CO' ? ADDR('CO', 'Denver', '80202') : ADDR('OR', 'Portland', '97209') }], confirm: true });
    s.d = await s.read();
    s.p.f.lineId = s.d.lines.find((y) => y.id === s.l.id).id;
  }
  hooks.j = async (url, opts) => {
    const b = opts?.method === 'POST' ? JSON.parse(opts.body) : null;
    if (b) ops.push(b); else urls.push(url);
    if (b && fail?.(b)) throw new Error(fail(b));
    if (b?.op === 'reprice.start') throw new Error('Swap isn’t available inside Salesforce');
    return s.demo.route(url, opts);
  };
  return { ...s, ops, urls };
}

test('Swap at the store’s price takes its tax from the checkout', async () => {
  const { d, p, ops, urls } = await untaxed();
  await priceIt(d, p);
  const cp = p.cart.prices[`new:${SOCKS}`], r = x.request(p, d);
  assert.equal(cp.tax, null, 'the cart came back untaxed');
  assert.equal(r.add.tax.amount, r2(cp.amount * 0.0825));
  assert.ok(ops.some((b) => b.op === 'checkout.start'), 'the pricing cart went through the checkout');
  assert.ok(ops.some((b) => b.op === 'cart.discard' && b.cartId === p.cart.id), 'and was deleted');
  assert.ok(!ops.some((b) => /^checkout\.(pay|place)$/.test(b.op)), 'nothing paid or placed');
  assert.ok(!urls.some((u) => /Main St|Portland|Denver/.test(u)), 'no address in a URL');
  assert.ok(x.table(d, p).textContent.includes('The store’s tax'));
});

test('at a ship-to with two rates it sends two tax lines', async () => {
  const { d, p } = await untaxed('CO');
  await priceIt(d, p);
  const cp = p.cart.prices[`new:${SOCKS}`], r = x.request(p, d);
  assert.deepEqual(r.add.tax, taxAt([0.029, 0.0481], cp.amount, 'Sales tax'));
  const table = x.table(d, p), btn = table.all().find((e) => e.tagName === 'BUTTON' && /^2 tax lines/.test(e.textContent));
  assert.ok(btn, '2 tax lines');
  assert.equal(btn.getAttribute('aria-expanded'), 'false');
  p.f.tax = '3.00';
  assert.equal(r2(x.request(p, d).add.tax.reduce((s, y) => s + y.amount, 0)), 3, 'a typed sum is spread over them');
});

test('an untaxed checkout leaves the tax at the item’s rate', async () => {
  const { d, p, ops } = await untaxed('OR');
  await priceIt(d, p);
  assert.ok(ops.some((b) => b.op === 'checkout.start'));
  const tax = x.request(p, d).add.tax;
  assert.ok(!Array.isArray(tax));
  assert.equal(tax.rate, d.lines.find((y) => y.id === p.f.lineId).taxLines[0].rate, 'at the item’s rate');
  const cell = x.table(d, p).textContent;
  assert.ok(!cell.includes('The store’s tax'), 'not the store’s tax');
  assert.match(cell, /so at Merino tee’s rate/, 'how is rate');
});

test('a B2C Commerce cart, taxed by its pricing, gets no checkout', async () => {
  const { d, p, ops } = await untaxed();
  d.store = { ...d.store, type: 'B2CE' };
  await priceIt(d, p);
  assert.ok(!ops.some((b) => b.op === 'checkout.start'));
});

test('a failed checkout leaves the tax at the item’s rate, says why, and the cart is deleted once', async () => {
  const { d, p, ops } = await untaxed(null, (b) => b.op === 'checkout.update' && 'The store is down');
  await priceIt(d, p);
  const cell = x.table(d, p).textContent;
  assert.match(cell, /The store’s checkout gave no tax: The store is down/);
  assert.match(cell, /so at Merino tee’s rate/, 'how is rate');
  assert.ok(!cell.includes('The store’s tax'));
  assert.equal(ops.filter((b) => b.op === 'cart.discard' && b.cartId === p.cart.id).length, 1, 'deleted once');
  assert.ok(!ops.some((b) => /^checkout\.(pay|place)$/.test(b.op)));
});

test('a ship-to with no street skips the checkout, says so, and the cart is deleted once', async () => {
  const s = await untaxed();
  const g = s.d.groups.find((y) => y.id === s.d.lines.find((l) => l.id === s.p.f.lineId).groupId) || s.d.groups[0];
  g.street = '';
  await priceIt(s.d, s.p);
  const cell = x.table(s.d, s.p).textContent;
  assert.match(cell, /The item’s ship-to has no address to check out at\./);
  assert.match(cell, /so at Merino tee’s rate/, 'how is rate');
  assert.equal(s.ops.filter((b) => b.op === 'cart.discard' && b.cartId === s.p.cart.id).length, 1, 'deleted once');
  assert.ok(!s.ops.some((b) => /^checkout\./.test(b.op)), 'no checkout call');
});

// A price cart that went through the checkout was deleted once read (`gone`): pricing again builds a new one and deletes
// nothing twice. Nor does a pricing that fails keep a cart that's gone, to be deleted again when the panel closes.
test('pricing again after a checkout deletes no cart twice', async () => {
  let fails = false;
  const { d, p, ops } = await untaxed(null, (b) => fails && b.op === 'cart.build' && 'The store is busy');
  await priceIt(d, p);
  const first = p.cart.id;
  assert.equal(p.cart.gone, true);
  await priceIt(d, p);
  const second = p.cart.id;
  assert.ok(second && second !== first, 'a new cart');
  fails = true;
  await priceIt(d, p);
  assert.match(p.cart.error, /The store is busy/);
  assert.equal(p.cart.id, null, 'the cart before is gone: none is kept');
  for (const id of [first, second]) assert.equal(ops.filter((b) => b.op === 'cart.discard' && b.cartId === id).length, 1, `${id} is deleted once`);
});

// A typed amount no longer says what rate it is, so it goes without the store's (as Edit's typedTax sends one).
test('a typed tax over the checkout’s one rate goes without that rate', async () => {
  const { d, p } = await untaxed();
  await priceIt(d, p);
  assert.ok(x.request(p, d).add.tax.rate != null, 'the store’s rate, untyped');
  p.f.tax = '2.00';
  assert.deepEqual(x.request(p, d).add.tax, { name: 'Sales tax', amount: 2 });
});
