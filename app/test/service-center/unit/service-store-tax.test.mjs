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
// A change order never works tax out again, so when Edit or Swap is priced through the store's cart and the store taxed it,
// the store's tax goes on the order: Edit brings each line's tax lines to it (taxLinesTo), a new tax line where a line has
// none, and an added product's goes on its new line, as a swap's replacement's does. What's typed in Edit's rows wins.
// With prices kept, or an untaxed cart, each changed line's tax follows its own rate instead (service/edit-tax.js).
// Edit's "Reprice in store" takes the prices from one cart for the whole order and the tax, methods and fees from a checkout
// per ship-to (service/ship-tos.js askShips): each line is taxed at its own ship-to's rates, on the store's price for it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from "../../support/fake-dom.mjs";
import { fast, counted, until, idle, calls } from "../../support/store-asks.mjs";

const dom = installDom();
const { S, hooks } = await import("../../../public/service-center/ui.js");
const { productSearch, taxLinesTo } = await import("../../../public/service-center/panel-kit.js");
const { renderWork, openPanel, closePanel, panelRequest, panelMissing, availableActions } = await import("../../../public/service-center/order.js");
const { addProduct } = await import("../../../public/service-center/change.js");
const { addShip } = await import("../../../public/service-center/ship-tos.js");
const { taxAt, followTax } = await import("../../../public/service-center/edit-tax.js");
const { createDemo } = await import("../../../public/service-center/demo.js");
const { createActions } = await import("../../../public/service-center/actions/om-actions.js");
const { isStoreRounding, storeRounding } = await import("../../../public/service-center/panel-kit.js");
fast();

const wait = (ms = 300) => new Promise((r) => setTimeout(r, ms));
const r2 = (n) => Math.round(n * 100) / 100;
const followed = (l, q) => r2((l.unitPrice * q + (l.adjustments || []).reduce((s, a) => s + a.amount, 0)) * 0.0825); // the demo's Sales tax, after discounts
const drawn = () => { const el = dom.root(); renderWork(el); return el.all(); };
const button = (els, text) => els.find((e) => e.tagName === 'BUTTON' && e.textContent.trim() === text);
const hit = (els, name) => els.find((e) => e.className.split(' ').includes('presult') && e.textContent.includes(name));
// A change, the draw that asks the store, and the wait until it has answered.
const settle = async () => { const p = S.panel; drawn(); await idle(p); drawn(); };
// The store's search for `text` in the panel, once it has answered (and asked the results' stock).
async function search(p, d, text) {
  const was = p.f.presults;
  productSearch(p, d, text);
  await until(() => p.f.presults !== was && !calls(), `the search for ${text}`);
}
const CO = { name: 'Avery Chen', street: '1600 Glenarm Pl', city: 'Denver', state: 'CO', postalCode: '80202', country: 'US' };

test('a line’s tax lines are brought to the store’s tax, shared by their amounts; a line with none gets one', () => {
  const l = { id: 'L1', taxLines: [{ id: 'T1', amount: 6 }, { id: 'T2', amount: 2 }] };
  assert.deepEqual(taxLinesTo(l, 4), { taxes: [{ id: 'T1', amount: 3 }, { id: 'T2', amount: 1 }], newTaxes: [] });
  assert.deepEqual(taxLinesTo(l, 8), { taxes: [], newTaxes: [] }, 'the same tax changes nothing');
  assert.deepEqual(taxLinesTo(l, 0), { taxes: [{ id: 'T1', amount: 0 }, { id: 'T2', amount: 0 }], newTaxes: [] }, 'a line coming off takes its tax with it');
  assert.deepEqual(taxLinesTo({ id: 'L1', taxLines: [{ id: 'T1', amount: 0 }, { id: 'T2', amount: 0 }] }, 1.5).taxes, [{ id: 'T1', amount: 1.5 }], 'all $0: the first takes it');
  assert.deepEqual(taxLinesTo({ id: 'L1', taxLines: [{ id: 'T1', amount: 1 }, { id: 'T2', amount: 1 }, { id: 'T3', amount: 1 }] }, 1).taxes.map((x) => x.amount), [0.33, 0.33, 0.34], 'the last takes the rounding');
  assert.deepEqual(taxLinesTo({ id: 'L1', taxLines: [] }, 2.5, 'Sales tax'), { taxes: [], newTaxes: [{ lineId: 'L1', name: 'Sales tax', amount: 2.5 }] });
  assert.deepEqual(taxLinesTo({ id: 'L1' }, 0), { taxes: [], newTaxes: [] });
});

// The first of Avery's sample orders from the Lightning store with `kind` open and a line of 2. Every action is recorded as it
// goes through hooks.j (`ops`); `overlaps` is each cart the store made while another of the panel's was still out. `fail`
// makes an op's next N calls fail; `slow` holds an op's answer, in ms; `reply(url, r)` changes what the sample org answers.
async function orderWith(kind, { fail = {}, slow = {}, reply = (url, r) => r } = {}) {
  const demo = createDemo({ latency: false }), ops = [], open = new Set(), overlaps = [];
  hooks.j = counted(async (url, opts) => {
    const b = opts?.method === 'POST' ? JSON.parse(opts.body) : null, makes = b?.op === 'cart.build' || b?.op === 'reprice.start';
    if (b) ops.push(b);
    if (b && fail[b.op] > 0) { fail[b.op]--; throw new Error('The store is busy: try again in a moment.'); }
    if (makes && open.size) overlaps.push([b.op, ...open]);
    if (b && slow[b.op]) await wait(slow[b.op]);
    const r = reply(url, await demo.route(url, opts));
    if (makes && r.cartId) open.add(r.cartId);
    if (b?.op === 'cart.discard') open.delete(b.cartId);
    return r;
  });
  Object.assign(hooks, { render: () => {}, go: () => {}, inOrg: false, apiAccess: false });
  const svc = await demo.route('/api/service/customer/DACC00000000001');
  S.cust = { id: 'DACC00000000001', svc, err: {} };
  for (const o of svc.orders) {
    const d = await demo.route(`/api/cs/order/${o.Id}`);
    if (d.store?.type === 'B2C' && d.can.reprice && availableActions(d).order.includes(kind) && d.lines.some((l) => l.editable && l.qty > 1)) {
      S.order = { id: d.order.Id, data: d, error: null }; S.panel = null; openPanel(kind);
      return { d, p: S.panel, ops, overlaps, act: (b) => demo.route('/api/cs/action', { method: 'POST', body: JSON.stringify(b) }) };
    }
  }
  throw new Error(`no sample order has ${kind} open with a line of 2`);
}
async function addHoodie(p, d) {
  await search(p, d, 'hoodie');
  hit(drawn(), 'Sun hoodie').listeners.click[0]();
}

test('Edit repriced in the store puts the store’s tax on each line, and on the product it adds', async () => {
  const { d, p, act } = await orderWith('edit'), two = d.lines.find((l) => l.editable && l.qty > 1);
  p.f.reason = d.reasons[0];
  p.f.qty[two.id] = String(two.qty - 1);
  await addHoodie(p, d);
  button(drawn(), 'Reprice through cart').listeners.click[0]();
  await settle();
  assert.equal(p.cart.taxed, true, 'a copy of the order is taxed as it’s priced');
  // Its one ship-to's checkout taxes it at the store's rate there (8.25% in Texas, on the sample org), on the store's prices.
  const hoodie = p.f.add[0].productId, cp = p.cart.prices, b = panelRequest(p, d);
  const byTax = new Map(b.taxes.map((x) => [x.id, x.amount]));
  for (const l of d.lines.filter((x) => x.editable)) {
    const want = r2(cp[l.id].amount * 0.0825), line = l.taxLines[0];
    assert.equal(byTax.get(line.id) ?? line.amount, want, `${l.name}: its tax line takes the store’s tax`);
  }
  assert.ok(byTax.has(two.taxLines[0].id) && byTax.get(two.taxLines[0].id) < two.taxLines[0].amount, 'one fewer: less tax');
  assert.deepEqual(b.add[0].tax, { name: 'Sales tax', rate: 8.25, amount: r2(cp[`new:${hoodie}`].amount * 0.0825) }, 'the added product’s, named as the order’s tax lines are');
  assert.equal(panelMissing(p, d, b), null);
  const els = drawn();
  assert.ok(els.some((e) => e.tagName === 'TH' && e.textContent === 'Tax'), 'a Tax column');
  assert.ok(els.some((e) => /The products’ tax comes to \$[\d.]+ \(was \$[\d.]+\)\. The store worked it out for the lines it taxed/.test(e.textContent)), 'the note says what the store worked out');
  const pv = await act(b);
  assert.ok(Math.abs(pv.preview.tax) >= 0.005, 'the preview has the tax');

  // What's typed in a row wins over the store's.
  p.f.x.storeNew[`new:${hoodie}`] = '5';
  p.f.x.tax[two.taxLines[0].id] = '1';
  const typed = panelRequest(p, d);
  assert.equal(typed.add[0].tax.amount, 5);
  assert.equal(typed.taxes.find((x) => x.id === two.taxLines[0].id).amount, 1);

  // Keeping the order's prices, each line's tax follows its own rate, and the added product takes its ship-to's.
  button(drawn(), 'Keep prices').listeners.click[0]();
  p.f.x.storeNew = {}; p.f.x.tax = {};
  const kept = panelRequest(p, d);
  assert.deepEqual(kept.taxes, [{ id: two.taxLines[0].id, amount: followed(two, two.qty - 1) }]);
  assert.equal(kept.newTaxes, undefined);
  assert.deepEqual(kept.add[0].tax, { amount: r2(p.f.add[0].unitPrice * 0.0825), name: 'Sales tax', rate: 8.25 });
  S.order = null; S.panel = null;
});

test('an untaxed cart: each line’s tax follows its own rate, and the note says so', async () => {
  const { d, p } = await orderWith('edit'), two = d.lines.find((l) => l.editable && l.qty > 1);
  p.f.reason = d.reasons[0];
  p.f.qty[two.id] = String(two.qty - 1);
  p.f.pricing = 'cart';
  p.cart = { id: 'C1', done: true, taxed: false, failed: [], mismatch: [], how: 'lines',
    prices: Object.fromEntries(d.lines.map((l) => [l.id, { unit: l.unitPrice, amount: l.unitPrice * (l.id === two.id ? two.qty - 1 : l.qty), list: null, tax: null }])) };
  p.cart.key = JSON.stringify([d.lines.filter((l) => l.editable).map((l) => (l.id === two.id ? two.qty - 1 : l.qty)), []]);
  const b = panelRequest(p, d);
  assert.deepEqual(b.taxes, [{ id: two.taxLines[0].id, amount: followed(two, two.qty - 1) }]);
  const els = drawn();
  assert.ok(els.some((e) => e.tagName === 'TH' && e.textContent === 'Tax'), 'the Tax column shows what follows');
  assert.ok(els.some((e) => /The store’s cart has no tax, so each line’s tax follows its own rate\./.test(e.textContent)));
  S.order = null; S.panel = null;
});

// ---------- Reprice in store, a checkout per ship-to ----------
const sumOf = (xs) => r2(xs.reduce((s, x) => s + x.amount, 0));
const shipCards = (els) => els.filter((e) => e.tagName === 'SECTION' && e.classList.contains('shipcard') && !e.classList.contains('new'));
const methodId = (d, name) => d.deliveryMethods.find((m) => m.name === name).id;
const done = () => { closePanel(); S.order = null; };

// Exercise the production preview gate with the request the panel built; only its transport is a fake.
async function previewAtGate(b, policy = null) {
  let input;
  const actions = createActions({ policy, send: async (method, path, body) => {
    assert.equal(method, 'POST');
    assert.match(path, /\/preview-change$/);
    input = body;
    return { status: 200, body: { success: true, changeBalances: {} } };
  } });
  await actions.run(b);
  return input;
}
// Its line of 2 taken down by one, and Reprice in store chosen.
async function repriced(opts) {
  const run = await orderWith('edit', opts), { d, p } = run, two = d.lines.find((l) => l.editable && l.qty > 1);
  p.f.reason = d.reasons[0];
  p.f.qty[two.id] = String(two.qty - 1);
  button(drawn(), 'Reprice through cart').listeners.click[0]();
  return { ...run, two, g: d.groups[0] };
}

test('two ship-tos: each line taxed at its own ship-to’s rate, one cart at a time', async () => {
  const { d, p, ops, overlaps } = await orderWith('edit'), two = d.lines.find((l) => l.editable && l.qty > 1), s = addShip(p, d);
  p.f.reason = d.reasons[0];
  p.f.qty[two.id] = String(two.qty - 1);
  Object.assign(s.ship, CO);
  p.f.searchIn = 'g1';
  await search(p, d, 'hoodie');
  addProduct(p.f.presults.find((x) => x.name === 'Sun hoodie'), 'g1');
  button(drawn(), 'Reprice through cart').listeners.click[0]();
  await settle(); await settle();
  const cp = p.cart.prices, b = panelRequest(p, d), hoodie = p.f.add[0];
  assert.equal(panelMissing(p, d, b), null);
  const a = b.add.find((x) => x.newGroup === 'g1' && x.kind !== 'charge');
  assert.equal(a.lineAmount, cp[`new:${hoodie.productId}`].amount, 'at the price the whole order’s cart gave it');
  assert.deepEqual(a.tax, taxAt([0.029, 0.0481], cp[`new:${hoodie.productId}`].amount, 'Sales tax'), 'taxed where it goes: Denver’s two rates');
  const mine = b.taxes.filter((x) => two.taxLines.some((tl) => tl.id === x.id));
  assert.equal(sumOf(mine), r2(cp[two.id].amount * 0.0825), 'the changed line at its own ship-to’s rate, on its store price');
  assert.deepEqual(overlaps, [], `one cart at a time: ${ops.map((x) => x.op).join(', ')}`);
  assert.equal(ops.filter((x) => x.op === 'cart.build').length, 2, 'the price cart is deleted once read, and each ship-to gets a cart of its own');
  assert.ok(!ops.some((x) => /^checkout\.(pay|place)$/.test(x.op)));
  done();
});

test('a repriced line moved between ship-tos keeps the whole store amount across both destinations', async () => {
  const { d, p } = await orderWith('edit');
  const line = d.lines.find((l) => l.editable && !l.bundleId && l.qty > 1);
  const s = addShip(p, d);
  Object.assign(s.ship, CO);
  p.f.reason = d.reasons[0];
  p.f.qty[line.id] = '3';
  s.move[line.id] = '2';
  button(drawn(), 'Reprice through cart').listeners.click[0]();
  await settle(); await settle();
  Object.assign(p.cart.prices[line.id], { amount: 10, unit: 3.33 });
  const b = panelRequest(p, d), here = b.lines.find((x) => x.id === line.id), there = b.add.find((x) => x.productId === line.productId);
  const rounding = there.adjustments.find(isStoreRounding);
  assert.deepEqual([there.quantity, there.unitPrice, there.lineAmount, rounding.amount], [2, 3.34, 6.68, 0.01]);
  assert.deepEqual([here.quantity, here.unitPrice, here.lineAmount], [1, 3.33, 3.33]);
  assert.equal(r2(here.lineAmount + there.lineAmount - rounding.amount), 10);
  const input = await previewAtGate(b);
  assert.ok(input.orderItemAdjustmentLineSummaries.some((x) => x.orderItemAdjustmentLineSummary.Amount === -0.01));
  p.f.qty[line.id] = '2';
  s.move[line.id] = '1';
  await settle(); await settle();
  p.cart.prices[line.id].amount = 2.07;
  const half = panelRequest(p, d);
  assert.equal(half.lines.find((x) => x.id === line.id).lineAmount, 1.04);
  assert.equal(half.taxes.find((x) => x.id === line.taxLines[0].id).amount, 0.09, 'the retained half is taxed on $1.04 at 8.25%');
  done();
});

test('fractional store totals on existing and added lines preview at the gate; repeating the quote keeps its adjustment', async () => {
  const { d, p } = await orderWith('edit'), line = d.lines.find((l) => l.editable && !l.bundleId && l.qty > 1);
  p.f.reason = d.reasons[0];
  p.f.qty[line.id] = '3';
  await addHoodie(p, d);
  const added = p.f.add[0];
  added.quantity = 3;
  button(drawn(), 'Reprice through cart').listeners.click[0]();
  await settle();
  Object.assign(p.cart.prices[line.id], { amount: 10, unit: 3.34 });
  Object.assign(p.cart.prices[`new:${added.productId}`], { amount: 10.01, unit: 3.34 });
  const b = panelRequest(p, d), here = b.lines.find((x) => x.id === line.id), there = b.add.find((x) => x.productId === added.productId);
  const residual = b.newAdjustments.find((x) => x.lineId === line.id && isStoreRounding(x));
  assert.deepEqual([here.quantity, here.unitPrice, here.lineAmount, residual.amount], [3, 3.34, 10.02, 0.02]);
  assert.deepEqual([there.quantity, there.unitPrice, there.lineAmount, there.adjustments.find(isStoreRounding).amount], [3, 3.34, 10.02, 0.01]);
  assert.equal(there.tax.amount, r2(10.01 * 0.0825));
  await previewAtGate(b);
  const cap = async () => ({ ...d, policy: { adjust: { enforce: 'block', maxAmount: 0, currency: d.order.CurrencyIsoCode } }, discounted: { total: 0 } });
  await assert.rejects(previewAtGate({ op: b.op, orderSummaryId: b.orderSummaryId, reason: b.reason, add: [there] }, cap),
    /This takes \$0\.01 off/, 'the rounding adjustment passes through the same discount cap');
  // What the order read returns after the first edit. Repricing it at the same total must be idempotent.
  Object.assign(line, { qty: 3, unitPrice: 3.34, lineAmount: 10.02, adjustments: [...line.adjustments, { ...residual, id: 'DAJ000000000001', amount: -0.02 }] });
  const again = panelRequest(p, d);
  assert.ok(!again.lines.some((x) => x.id === line.id));
  assert.ok(!again.newAdjustments?.some((x) => x.lineId === line.id && isStoreRounding(x)));
  assert.ok(!again.adjustments?.some((x) => x.id === 'DAJ000000000001'));
  // A quote of $10.02 divides evenly. The prior adjustment must come off.
  p.cart.prices[line.id].amount = 10.02;
  const even = panelRequest(p, d);
  assert.deepEqual(even.adjustments.find((x) => x.id === 'DAJ000000000001'), { id: 'DAJ000000000001', amount: 0 });
  await previewAtGate(even);
  done();
});

test('an untouched inline line keeps its existing store promotion while an unrelated discount changes', async () => {
  const { d, p } = await orderWith('edit'), line = d.lines.find((l) => l.editable && !l.bundleId && l.qty > 1);
  line.lineAmount = r2(line.qty * line.unitPrice - 0.13);
  p.f.reason = d.reasons[0];
  p.f.x.newAdj.push({ lineId: line.id, name: 'Goodwill', amount: '1', note: '' });
  const b = panelRequest(p, d);
  assert.ok(!b.lines.some((x) => x.id === line.id));
  assert.deepEqual(b.newAdjustments, [{ lineId: line.id, name: 'Goodwill', amount: 1 }]);
  await previewAtGate(b);
  done();
});

test('an existing ship-to’s charge takes the store’s fee for its method', async () => {
  const { d, p, g } = await repriced(), ch = d.charges.find((c) => c.editable && c.groupId === g.id);
  await settle();
  p.f.methods[g.id] = methodId(d, '2-Day Express');
  let b = panelRequest(p, d);
  assert.deepEqual(b.lines.find((x) => x.id === ch.id), { id: ch.id, quantity: 1, unitPrice: 14.99, lineAmount: 14.99 }, 'the store’s fee for 2-Day Express');
  assert.deepEqual(b.groups, [{ id: g.id, methodId: methodId(d, '2-Day Express') }]);
  assert.equal(panelMissing(p, d, b), null, 'another method sends nothing to the store: its fee is the checkout’s');
  // Its card's picker lists the store's methods with their fees, and the charge's price says what it was.
  const card = shipCards(drawn())[0], pick = card.all().find((e) => e.tagName === 'SELECT' && e.dataset?.key === `method:${g.id}`);
  assert.deepEqual(pick.children.map((o) => o.textContent), ['Ground · $7.99', '2-Day Express · $14.99', 'Overnight · $29.99']);
  const price = card.all().find((e) => e.tagName === 'INPUT' && e.dataset?.key === `p:${ch.id}`);
  assert.equal(price.value, '14.99');
  assert.ok(price.parentNode.textContent.includes('was $7.99'), price.parentNode.textContent);
  // What's typed wins.
  p.f.price[ch.id] = '5';
  b = panelRequest(p, d);
  assert.equal(b.lines.find((x) => x.id === ch.id).unitPrice, 5);
  // A ship-to with no charge line gets none.
  delete p.f.price[ch.id];
  d.charges = [];
  b = panelRequest(p, d);
  assert.ok(!b.lines.some((x) => x.id === ch.id) && !b.add.some((x) => x.kind === 'charge'));
  done();
});

// The order's own ship-to says what its checkout is doing through the same reasons Preview reads (ship-tos.js shipReason's
// kinds): asking, or priced before the last change, keeps Preview off; a checkout that failed doesn't (its lines' tax is the
// store's cart's, else their own rate's), and nor does one with no tax.
test('an order’s own ship-to says what its checkout is doing, and Preview agrees', async () => {
  let { d, p, g, two, ops } = await repriced({ slow: { 'checkout.start': 400 } });
  const card = () => shipCards(drawn())[0], missing = () => panelMissing(p, d, panelRequest(p, d));
  await until(() => ops.some((b) => b.op === 'checkout.start'), 'its checkout');
  assert.equal(missing(), `Asking the store about ${g.name}…`);
  assert.ok(card().textContent.includes(`Asking the store about ${g.name}…`), card().textContent);
  await settle();
  assert.equal(missing(), null);
  // Another address: the cart's prices still stand, but its checkout was for the old one.
  p.f.ships[g.id] = { name: g.name, street: '500 Main St', city: g.city, state: g.state, postalCode: g.postalCode, country: g.country };
  assert.equal(missing(), `${g.name} was priced before this change: asking the store again.`);
  assert.ok(card().textContent.includes(`${g.name} was priced before this change: asking the store again.`));
  await settle(); await idle(p); drawn();
  assert.equal(missing(), null);
  assert.ok(!card().textContent.includes('asking the store'), card().textContent);
  done();

  // A checkout that failed: the card says why, with Ask again, and Preview stays on, the line's tax the store's cart's.
  ({ d, p, g, two } = await repriced({ fail: { 'checkout.start': 1 } }));
  await settle();
  assert.ok(card().textContent.includes(`The store’s checkout for ${g.name} failed: The store is busy: try again in a moment.`), card().textContent);
  assert.equal(missing(), null);
  const b = panelRequest(p, d), cp = p.cart.prices;
  assert.equal(sumOf(b.taxes.filter((x) => two.taxLines.some((tl) => tl.id === x.id))), cp[two.id].tax, 'the price cart’s own tax');
  card().all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Ask again').listeners.click[0]();
  assert.equal(missing(), `Asking the store about ${g.name}…`);
  await settle();
  assert.ok(!card().textContent.includes('failed'), card().textContent);
  done();

  // A store that taxes nothing (the demo org's Alpine): its card says so, and each line's tax follows its own rate.
  const untaxed = (url, r) => (url.startsWith('/api/cs/cart/') && r?.breakdown
    ? { ...r, breakdown: { ...r.breakdown, lines: r.breakdown.lines.map((x) => ({ ...x, tax: [] })), shipping: (r.breakdown.shipping || []).map((x) => ({ ...x, tax: [] })) } } : r);
  ({ d, p, two } = await repriced({ reply: untaxed }));
  await settle();
  assert.equal(p.cart.taxed, false);
  assert.ok(card().textContent.includes('The store gave no tax for this address: each item’s tax follows its own rate, and any of it can be typed.'), card().textContent);
  assert.equal(missing(), null);
  const t2 = panelRequest(p, d).taxes.find((x) => x.id === two.taxLines[0].id);
  assert.equal(t2.amount, followTax(two, { lineAmount: p.cart.prices[two.id].amount })[0].amount, 'at its own rate, on its store price');
  // A line taken off takes its tax with it, which isn't the store working tax out: the note still says it gave none.
  p.f.qty[two.id] = '0';
  await settle();
  const note = drawn().find((e) => e.className === 'note' && e.textContent.includes('cart'))?.textContent || '';
  assert.ok(note.includes('The store’s cart has no tax') && !note.includes('The store worked it out'), note);
  done();
});

// The store doesn't offer the ship-to's own method there (Ground, taken out of the sample store's checkout): the ship-to keeps
// it, with its own charge and no method sent, and its card says so. A store's method goes, at its fee, once it's picked.
test('a ship-to whose method the store doesn’t offer keeps it until another is picked', async () => {
  let ground = null;
  const noGround = (url, r) => (ground && r?.groups?.[0]?.methods ? { ...r, groups: [{ ...r.groups[0], methods: r.groups[0].methods.filter((m) => m.id !== ground),
    selected: r.groups[0].selected === ground ? r.groups[0].methods.find((m) => m.id !== ground).id : r.groups[0].selected }] } : r);
  const { d, p } = await orderWith('edit', { reply: noGround }), g = d.groups[0], ch = d.charges.find((c) => c.editable && c.groupId === g.id);
  ground = methodId(d, 'Ground');
  assert.equal(g.methodId, ground);
  p.f.reason = d.reasons[0];
  button(drawn(), 'Reprice through cart').listeners.click[0]();
  await settle();
  let b = panelRequest(p, d);
  assert.deepEqual(b.groups, [], 'no method sent');
  assert.ok(!b.lines.some((x) => x.id === ch.id), 'its charge stays as it is');
  const card = () => shipCards(drawn())[0], pick = () => card().all().find((e) => e.tagName === 'SELECT' && e.dataset?.key === `method:${g.id}`);
  assert.ok(card().textContent.includes('The store doesn’t offer Ground here, so it stays as it is.'), card().textContent);
  assert.deepEqual(pick().children.map((o) => [o.textContent, !!o.selected]), [['Ground', true], ['2-Day Express · $14.99', false], ['Overnight · $29.99', false]]);
  pick().listeners.change[0]({ target: { value: methodId(d, '2-Day Express') } });
  b = panelRequest(p, d);
  assert.deepEqual(b.groups, [{ id: g.id, methodId: methodId(d, '2-Day Express') }], 'picked: the store’s method');
  assert.equal(b.lines.find((x) => x.id === ch.id)?.unitPrice, 14.99, 'at its fee');
  assert.ok(!card().textContent.includes('doesn’t offer'));
  assert.equal(panelMissing(p, d, b), null);
  done();
});

// A delivery group with no method of its own sends none until one is picked, so its picker shows none chosen, not the
// store's first.
test('a ship-to with no method of its own shows none chosen under Reprice, and sends none', async () => {
  const { d, p, g } = await repriced();
  Object.assign(g, { methodId: null, method: null });
  await settle();
  const pick = () => shipCards(drawn())[0].all().find((e) => e.tagName === 'SELECT' && e.dataset?.key === `method:${g.id}`);
  assert.deepEqual(pick().children.map((o) => [o.value, o.textContent, !!o.selected]), [['', 'Choose…', true],
    [methodId(d, 'Ground'), 'Ground · $7.99', false], [methodId(d, '2-Day Express'), '2-Day Express · $14.99', false], [methodId(d, 'Overnight'), 'Overnight · $29.99', false]]);
  assert.deepEqual(panelRequest(p, d).groups, [], 'nothing sent for it');
  pick().listeners.change[0]({ target: { value: methodId(d, 'Overnight') } });
  assert.deepEqual(panelRequest(p, d).groups, [{ id: g.id, methodId: methodId(d, 'Overnight') }]);
  assert.deepEqual(pick().children.filter((o) => o.selected).map((o) => o.textContent), ['Overnight · $29.99']);
  done();
});

// "Ask again" sends focus to the card's status, which says it's asking; once the store answers there may be nothing left to
// say, and focus still has somewhere to be.
test('Ask again on an order’s own ship-to keeps focus there once the store answers', async () => {
  const { p, g } = await repriced({ fail: { 'checkout.start': 1 } });
  await settle();
  const key = `nsa:${g.id}`, css = globalThis.CSS;
  shipCards(drawn())[0].all().find((e) => e.tagName === 'BUTTON' && e.textContent === 'Ask again').listeners.click[0]();
  globalThis.CSS = { escape: (v) => v }; // for keepFocus, once something has focus
  document.activeElement = { dataset: { key } }; // where Ask again puts focus (focusKey)
  try {
    await settle();
    assert.ok(p.checkouts[g.id]?.rates?.taxed, 'the store answered, taxed');
    assert.ok(drawn().some((e) => e.dataset?.key === key), 'the focused status is still drawn');
  } finally { document.activeElement = null; globalThis.CSS = css; done(); }
});

// A changed address taxes the charge at the store's rate for it there, as it does the lines.
test('an order’s own ship-to’s charge is taxed at the store’s rate for it at the new address', async () => {
  const { d, p, g } = await repriced(), ch = d.charges.find((c) => c.editable && c.groupId === g.id);
  await settle();
  p.f.ships[g.id] = { ...CO, name: g.name };
  p.f.methods[g.id] = methodId(d, '2-Day Express');
  await settle();
  const b = panelRequest(p, d);
  assert.equal(b.lines.find((x) => x.id === ch.id)?.unitPrice, 14.99);
  assert.equal(sumOf(b.taxes.filter((x) => ch.taxLines.some((tl) => tl.id === x.id))), sumOf(taxAt([0.029, 0.0481], 14.99)), 'Denver’s rates on its fee, not its old 8.25%');
  done();
});

// What stays of the swapped item keeps its price, so it keeps its share of its tax (service-swap-tax.test.mjs has the rest).
test('Swap at the store’s price takes the store’s tax for the replacement; what stays of the item keeps its share', async () => {
  const { d, p, act } = await orderWith('swap'), two = d.lines.find((l) => l.editable && l.qty > 1);
  p.f.reason = d.reasons[0]; p.f.lineId = two.id; p.f.qty = '1';
  await addHoodie(p, d);
  button(drawn(), 'The store’s price').listeners.click[0]();
  button(drawn(), 'Price it in the store').listeners.click[0]();
  await idle(p);
  const cp = p.cart.prices, b = panelRequest(p, d);
  const tl = two.taxLines[0];
  assert.deepEqual(b.taxes, [{ id: tl.id, amount: Math.round((tl.amount * (two.qty - 1)) / two.qty * 100) / 100 }], 'the item’s tax line, for the ones that stay');
  assert.deepEqual(b.add.tax, { amount: cp[`new:${p.f.add.productId}`].tax, name: 'Sales tax' });
  assert.equal(panelMissing(p, d, b), null);
  const els = drawn();
  assert.ok(els.some((e) => e.tagName === 'TH' && e.textContent === 'Tax'));
  const pv = await act(b);
  assert.ok(Math.abs(pv.preview.tax) >= 0.005);
  S.order = null; S.panel = null;
});

test('a swap retains a nondivisible store subtotal, its promotion and its tax through the preview gate', async () => {
  const { d, p } = await orderWith('swap'), line = d.lines.find((l) => l.editable && l.qty > 1);
  Object.assign(p.f, { reason: d.reasons[0], lineId: line.id, qty: '2' });
  await addHoodie(p, d);
  button(drawn(), 'The store’s price').listeners.click[0]();
  button(drawn(), 'Price it in the store').listeners.click[0]();
  await idle(p);
  Object.assign(p.cart.prices[`new:${p.f.add.productId}`], { sales: 5.01, subtotal: 10.01, amount: 9.01, off: 1, promos: [{ name: 'Sale', amount: 1 }], tax: 0.74 });
  const b = panelRequest(p, d), a = b.add;
  assert.deepEqual([a.unitPrice, a.quantity, a.lineAmount, a.adjustments.find(isStoreRounding).amount], [5.01, 2, 10.02, 0.01]);
  assert.deepEqual(a.adjustments.find((x) => x.name === 'Sale'), { name: 'Sale', amount: 1 });
  assert.equal(r2(a.lineAmount - sumOf(a.adjustments) + a.tax.amount), 9.75);
  await previewAtGate(b);
  done();
});

test('Keep price carries the rounding adjustment through a swap for the next Edit store quote', async () => {
  const { d, p, act } = await orderWith('swap'), orderSummaryId = d.order.Id, reason = d.reasons[0];
  const read = () => hooks.j(`/api/cs/order/${orderSummaryId}`);
  const [rounding] = storeRounding(0.02);
  const source = { productId: 'DP0040000000000', name: 'Trek socks 3-pack', groupId: d.groups[0].id, quantity: 3, unitPrice: 24, lineAmount: 72,
    adjustments: [rounding, { name: 'Goodwill', amount: 0.25, note: 'Customer service' }] };
  await act({ op: 'change.submit', confirm: true, orderSummaryId, reason, add: [source] });
  const before = await read(), added = before.lines.find((l) => !d.lines.some((old) => old.id === l.id));
  S.order.data = before;
  Object.assign(p.f, { reason, lineId: added.id, qty: '3' });
  await search(p, before, 'mug');
  hit(drawn(), 'Camp mug').listeners.click[0]();
  assert.equal(p.f.pricing, 'inline');
  p.f.qty = '1';
  const partial = panelRequest(p, before);
  assert.deepEqual(partial.add.adjustments, [{ ...rounding, amount: 0.01 }, { name: 'Goodwill', amount: 0.08 }]);
  p.f.qty = '3';
  const b = panelRequest(p, before);
  assert.deepEqual(b.add.adjustments, [rounding, { name: 'Goodwill', amount: 0.25 }]);
  assert.equal(r2(b.add.lineAmount - sumOf(b.add.adjustments)), 71.73);
  assert.equal(drawn().find((e) => e.dataset.key === 'sd').value, '0.27');
  const input = await previewAtGate(b);
  const copy = input.orderItemAdjustmentLineSummaries.find((row) => row.orderItemAdjustmentLineSummary.Description === rounding.note);
  assert.equal(copy.orderItemAdjustmentLineSummary.Amount, -0.02);
  assert.equal(copy.orderItemAdjustmentLineSummary.OrderItemSummaryId, '@{new1}');
  p.f.disc = '0.27';
  const typed = panelRequest(p, before);
  assert.ok(typed.add.adjustments.every((a) => !isStoreRounding(a)));
  assert.equal(sumOf(typed.add.adjustments), 0.27);
  p.f.disc = null;
  await act({ ...b, op: 'swap.submit', confirm: true });
  const after = await read(), line = after.lines.find((l) => !before.lines.some((old) => old.id === l.id));
  const stored = line.adjustments.find(isStoreRounding);
  assert.deepEqual([line.lineAmount, line.adjusted, stored.amount], [72, 71.73, -0.02]);

  closePanel(); S.order.data = after; openPanel('edit');
  const edit = S.panel;
  edit.f.reason = reason;
  button(drawn(), 'Reprice through cart').listeners.click[0]();
  await settle();
  edit.cart.prices[line.id].amount = 71.98;
  const same = panelRequest(edit, after);
  assert.ok(!same.newAdjustments?.some((a) => a.lineId === line.id));
  assert.ok(!same.adjustments?.some((a) => a.id === stored.id));
  edit.cart.prices[line.id].amount = 72;
  const even = panelRequest(edit, after);
  assert.deepEqual(even.adjustments.find((a) => a.id === stored.id), { id: stored.id, amount: 0 });
  const goodwill = line.adjustments.find((a) => a.name === 'Goodwill');
  assert.ok(!even.adjustments.some((a) => a.id === goodwill.id));
  done();
});
