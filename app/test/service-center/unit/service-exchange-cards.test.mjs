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
// Exchange's two cards (service/exchange-view.js), against the sample org, laid out as New order lays out its lines: Coming
// back (each unit with its share of its line's discounts and tax, and what it's worth) and Going out (each replacement as the
// store priced it, its promotion read-only, a price or tax typed over it, and when it arrives). A raised price goes with the
// request as a change; a lower one is refused; a quantity changed after a typed price needs pricing again, which clears it.
// Then the money once the changes go on: what they add and what's left (or owed) after them, while the card asked before
// Submit, and the hold at placing, are only for the store's prices (atPlacing). A ✕ hands focus on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from "../../support/fake-dom.mjs";

const dom = installDom();
const { S, hooks, money, r2, ratePct } = await import("../../../public/service-center/ui.js");
const { renderWork, openPanel, panelRequest, panelMissing, approval } = await import("../../../public/service-center/order.js");
const { createDemo } = await import("../../../public/service-center/demo.js");
const { priceReplacements, EXCHANGE_PANELS } = await import("../../../public/service-center/exchange.js");
const { comingBack, goingOut, freshBreakdown } = await import("../../../public/service-center/exchange-figures.js");
const { returnValue } = await import("../../../public/service-center/returns.js");
const { t } = await import("../../../public/service-center/i18n.js");

const tick = () => new Promise((r) => setTimeout(r, 5));
const until = async (f) => { for (let i = 0; i < 300 && !f(); i++) await tick(); };
const ACC = 'DACC00000000001';
const x = EXCHANGE_PANELS.exchange;

// One item coming back, a pair of socks going out (or `qty` of them), priced in the store. `over` changes the order as read.
async function exchanging({ qty = '1', over = {} } = {}) {
  const demo = createDemo({ latency: false });
  hooks.j = (url, opts) => demo.route(url, opts); hooks.render = () => {}; hooks.go = () => {};
  const svc = await demo.route(`/api/service/customer/${ACC}`);
  const id = svc.orders.find((o) => o.Status === 'Fulfilled').Id;
  const d = { ...(await demo.route(`/api/cs/order/${id}`)), ...over }, l = d.lines.find((y) => y.returnable > 0);
  const socks = (await demo.route(`/api/cs/products?q=socks&store=${d.store.id}&account=${d.order.AccountId}`)).list.find((y) => y.productId);
  S.cust = { id: ACC, svc, err: {} }; S.order = { id: d.order.Id, data: d, error: null }; S.panel = null;
  openPanel('exchange'); const p = S.panel;
  Object.assign(p.f, { reason: d.returnReasons[0], qty: { [l.id]: '1' }, repl: [{ productId: socks.productId, name: socks.name, sku: socks.sku, quantity: qty }] });
  await priceReplacements(d, p);
  await until(() => p.cart?.done || p.cart?.error);
  assert.ok(p.cart?.done, `priced: ${p.cart?.error}`);
  return { d, p, l, socks };
}
// Preview, as Agentforce's approval card runs it, and wait for Order Management's answer.
async function preview(p) {
  p.fillId ||= 'x1';
  approval(p.fillId).preview();
  await until(() => !p.busy);
  assert.ok(p.preview, `previewed: ${p.error}`);
}
const done = () => Object.assign(S, { cust: null, order: null, panel: null });
const draw = () => { const el = dom.root(); renderWork(el); return el; };
const tagged = (el, tag) => el.all().filter((e) => e.tagName === tag);
const cards = (el) => tagged(el, 'SECTION').filter((e) => e.classList.contains('xcard'));
const heads = (card) => tagged(card, 'TH').map((e) => e.textContent);
// A card's row for an item, by its name.
const rowOf = (card, name) => tagged(card, 'TBODY').flatMap((b) => b.children).find((r) => r.textContent.includes(name));
// What a money row's value says, whether it's text or elements.
const said = (v) => [v].flat().map((e) => (typeof e === 'string' ? e : e?.textContent ?? '')).join('');
// The socks' unit price as the store priced them.
const unitOf = (p, socks) => p.cart.data.breakdown.lines.find((y) => y.productId === socks.productId && !y.partOf).unit;
const costOf = (p) => goingOut(freshBreakdown(p), p.f).cost;

test('two cards, laid out as New order lays out its lines', async () => {
  await exchanging();
  const el = draw(), [back, out] = cards(el);
  assert.deepEqual(tagged(el, 'H5').map((e) => e.textContent), ['Coming back', 'Going out']);
  assert.deepEqual([back.getAttribute('aria-label'), out.getAttribute('aria-label')], ['Coming back', 'Going out']);
  assert.ok(back.classList.contains('card') && back.classList.contains('tablecard'));
  assert.deepEqual(heads(back), ['Product', 'Can come back', 'Coming back', 'Price', 'Discounts', 'Tax', 'Worth']);
  assert.deepEqual(heads(out), ['Product', 'Qty', 'Price', 'Discounts', 'Tax', 'They pay', '']);
  done();
});

test('what comes back is its share of the line', async () => {
  const { d, p, l } = await exchanging();
  const x = comingBack(d, p.f.qty).rows.find((r) => r.id === l.id), cells = rowOf(cards(draw())[0], l.name).children;
  assert.equal(cells[4].textContent, money(x.disc));
  assert.equal(cells[5].textContent, money(x.tax) + ratePct(x.rate), 'its tax, with the rate under it');
  assert.equal(cells[6].textContent, money(x.worth));
  assert.ok(x.worth > 0);
  assert.match(cards(draw())[0].textContent, /About/, 'until Preview, its total is the panel’s');
  done();
});

test('the store’s promotion is shown, not a field', async () => {
  const { socks } = await exchanging();
  const cell = rowOf(cards(draw())[1], socks.name).children[3];
  assert.equal(tagged(cell, 'INPUT').length, 0);
  assert.ok(cell.textContent.includes(money(4.8)), cell.textContent);
  assert.match(cell.textContent, /Fall sale/);
  done();
});

test('the store gave no tax', async () => {
  const { p } = await exchanging();
  assert.match(draw().textContent, /The store gave no tax for these/);
  // Nor in its totals: the replacements come to what their rows do.
  const bd = p.cart.data.breakdown, out = goingOut(bd, p.f);
  assert.deepEqual([bd.totals.tax, out.cost], [0, r2(out.rows.reduce((s, x) => s + x.total, 0))]);
  done();
});

test('a cart the store taxed keeps its tax, on its lines and in its totals', async () => {
  const demo = createDemo({ latency: false }), act = (b) => demo.route('/api/cs/action', { method: 'POST', body: JSON.stringify(b) });
  const id = (await demo.route(`/api/service/customer/${ACC}`)).orders.find((o) => o.Status === 'Fulfilled').Id, d = await demo.route(`/api/cs/order/${id}`);
  const socks = (await demo.route(`/api/cs/products?q=socks&store=${d.store.id}&account=${ACC}`)).list.find((x) => x.productId);
  // A B2C Commerce store taxes as it prices; a copy of an order (Edit's reprice) has the order's ship-to.
  const b2ce = (await act({ op: 'cart.build', storeId: 'D0ZE00000000003', accountId: ACC, lines: [{ productId: socks.productId, quantity: 1 }] })).cartId;
  const copy = (await act({ op: 'reprice.start', orderSummaryId: id })).cartId;
  for (const cart of [b2ce, copy]) {
    const { lines, totals } = (await demo.route(`/api/cs/cart/${cart}`)).breakdown, tax = r2(lines.flatMap((l) => l.tax).reduce((s, x) => s + x.amount, 0));
    assert.ok(tax > 0, 'its lines are taxed');
    assert.ok(Math.abs(totals.tax - tax) < 0.02, `${totals.tax} against ${tax}: only each line’s rounding apart`);
    assert.equal(totals.total, r2(totals.products + totals.promotions + totals.orderPromotions + totals.tax));
  }
});

test('a lower price is refused, a higher one is sent', async () => {
  const { d, p, socks } = await exchanging();
  const unit = p.cart.data.breakdown.lines.find((x) => x.productId === socks.productId && !x.partOf).unit;
  p.f.chg = { [socks.productId]: { price: '10' } };
  assert.match(panelMissing(p, d, panelRequest(p, d)), /can’t go below the store’s/);
  p.f.chg = {};
  // Typed into the Price field: it sets the change, and drops the customer's agreement.
  const price = tagged(cards(draw())[1], 'INPUT').find((e) => e.dataset.key === `xp:${socks.productId}`);
  assert.equal(price.getAttribute('aria-label'), `Price of ${socks.name}`);
  p.confirm = true;
  price.listeners.input[0]({ target: { value: '30' } });
  assert.deepEqual(p.f.chg, { [socks.productId]: { price: '30' } });
  assert.equal(p.confirm, false);
  const b = panelRequest(p, d);
  assert.equal(b.changes[0].unitPrice, 30);
  assert.equal(b.raise, r2((30 - unit) * 1));
  assert.equal(panelMissing(p, d, b), null);
  done();
});

test('the arrival estimate is for these replacements, until they change', async () => {
  const { p } = await exchanging();
  await until(() => p.est?.r);
  assert.ok(p.est?.r, 'the estimate was asked for');
  assert.match(cards(draw())[1].textContent, /Arrives/);
  p.f.repl[0].quantity = '2';
  assert.doesNotMatch(cards(draw())[1].textContent, /Arrives/);
  done();
});

test('a quantity changed after a typed price needs pricing again, which clears it', async () => {
  const { d, p, socks } = await exchanging();
  p.f.chg = { [socks.productId]: { price: '30' } };
  p.f.repl[0].quantity = '2';
  assert.equal(panelMissing(p, d, panelRequest(p, d)), t('exchange.changed'));
  await priceReplacements(d, p);
  await until(() => p.cart?.done || p.cart?.error);
  assert.deepEqual(p.f.chg, {});
  assert.equal('changes' in panelRequest(p, d), false);
  done();
});

test('replacement carts request the order currency and discard an unreadable or differently denominated quote', async () => {
  const { d, p } = await exchanging(), normal = hooks.j, ops = [];
  d.order.CurrencyIsoCode = 'EUR';
  let quoteCurrency = 'EUR';
  hooks.j = async (url, opts) => {
    if (opts?.method === 'POST') ops.push(JSON.parse(opts.body));
    const result = await normal(url, opts);
    if (!url.startsWith('/api/cs/cart/')) return result;
    return { ...result, cart: { ...result.cart, CurrencyIsoCode: quoteCurrency }, breakdown: { ...result.breakdown, currency: quoteCurrency } };
  };
  await priceReplacements(d, p);
  assert.equal(ops.find((op) => op.op === 'cart.build').currencyIsoCode, 'EUR');
  assert.ok(p.cart.done);
  for (quoteCurrency of ['USD', undefined]) {
    ops.length = 0;
    await priceReplacements(d, p);
    assert.equal(p.cart.data, undefined);
    assert.match(p.cart.error, /EUR/);
    assert.equal(panelRequest(p, d).cartId, '');
    const price = ops.find((op) => op.op === 'cart.price');
    assert.ok(ops.some((op) => op.op === 'cart.discard' && op.cartId === price.cartId));
  }
  ops.length = 0;
  d.order.CurrencyIsoCode = 'KWD';
  await priceReplacements(d, p);
  assert.match(p.cart.error, /KWD/);
  assert.equal(ops.length, 0);
  done();
});

// ---------- the money, after the agent's changes ----------
test('the money says what the changes come to', async () => {
  const { d, p, socks } = await exchanging();
  p.f.chg = { [socks.productId]: { price: String(r2(unitOf(p, socks) + 6)) } };
  await preview(p);
  const m = x.money(d, p, p.preview.raw), cost = costOf(p);
  assert.deepEqual(m.map(([label]) => label).slice(0, 4), [t('exchange.worth'), t('exchange.cost'), 'Your changes', 'After your changes']);
  assert.equal(m.length, 5);
  assert.ok(['Left over', 'They’d owe'].includes(m[4][0]), m[4][0]);
  assert.equal(said(m[1][1]), money(cost));
  assert.equal(said(m[2][1]), `+${money(6)}Worked out here: they go on the exchange order right after it’s placed, unless the warehouse already has it.`);
  assert.equal(said(m[3][1]), money(r2(cost + 6)));
  done();
});

// Review Focus 3: left over at the store's prices, then a raise. The card isn't asked before Submit (nothing's held at
// placing), and what's left over is what's left once the changes go on.
test('what’s left over shrinks by the raise, and no card is asked before Submit', async () => {
  const { d, p, socks } = await exchanging();
  p.f.chg = { [socks.productId]: { price: String(r2(unitOf(p, socks) + 6)) } };
  await preview(p);
  const raw = p.preview.raw, left = r2(returnValue(raw.preview) - costOf(p));
  assert.ok(left > 6, `left over ${left} at the store’s prices`);
  assert.equal(x.atPlacing(d, p, raw).required, 0);
  assert.deepEqual(x.bal(d, p, raw), { refundable: r2(left - 6), required: 0, raise: 6 });
  const last = x.money(d, p, raw)[4];
  assert.deepEqual([last[0], said(last[1])], ['Left over', money(r2(left - 6)) + t('exchange.refundedOnReceipt')]);
  const el = draw();
  assert.doesNotMatch(el.textContent, /A new card/);
  const where = tagged(el, 'DIV').find((e) => e.classList.contains('pv-where'));
  assert.match(where.textContent, new RegExp(`^Where the money goes${money(r2(left - 6)).replace(/[$.]/g, '\\$&')} back`), 'the money block says the same');
  assert.equal(approval('x1').blocked, null);
  done();
});

test('a raise owed with no way to take a card is blocked', async () => {
  const { d, p, socks } = await exchanging({ over: { cards: [], payGateway: false } });
  p.f.chg = { [socks.productId]: { price: String(r2(unitOf(p, socks) + 6)) } };
  await preview(p);
  // Order Management's preview says what comes back is worth 2 more than the replacements cost at the store's prices.
  const raw = p.preview.raw;
  raw.preview.refundable = r2(costOf(p) + 2);
  assert.equal(x.atPlacing(d, p, raw).required, 0, 'nothing is owed at placing');
  assert.equal(x.bal(d, p, raw).required, 4);
  assert.match(String(approval('x1').blocked), /your changes can’t be paid for/);
  assert.match(approval('x1').rows.map(([k, v]) => `${k} ${said(v)}`).join('\n'), /the rest right after the changes go on/, 'what Agentforce’s card shows');
  done();
});

test('the card at placing is for the store’s prices only', async () => {
  const { d, p, socks } = await exchanging({ qty: '40' });
  p.f.chg = { [socks.productId]: { price: String(r2(unitOf(p, socks) + 0.5)) } };
  await preview(p);
  const raw = p.preview.raw, at = x.atPlacing(d, p, raw).required, after = x.bal(d, p, raw).required;
  assert.ok(at > 0.05, `owed at placing: ${at}`);
  assert.equal(after, r2(at + 20));
  assert.match(draw().textContent, /Visa - 4242, on this order/, 'the card step shows: they owe at placing');
  S.panel.confirm = true;
  approval('x1').submit();
  await until(() => p.result || (p.error && !p.busy));
  assert.ok(p.result, `placed: ${p.error}`);
  assert.equal(p.result.paid.amount, at);
  assert.notEqual(p.result.paid.amount, after);
  done();
});

// ---------- what Task 6 left ----------
test('Coming back’s total is Order Management’s once previewed, and about again once a price is typed', async () => {
  const { p, socks } = await exchanging();
  await preview(p);
  const foot = () => tagged(cards(draw())[0], 'TFOOT')[0].textContent;
  assert.ok(foot().includes(money(returnValue(p.preview.raw.preview))), foot());
  assert.doesNotMatch(foot(), /About/);
  const price = tagged(cards(draw())[1], 'INPUT').find((e) => e.dataset.key === `xp:${socks.productId}`);
  price.listeners.input[0]({ target: { value: '30' } });
  assert.match(foot(), /About/);
  done();
});

test('a typed figure that isn’t an amount, or a tax below the store’s, is refused', async () => {
  const { d, p, socks } = await exchanging(), name = socks.name, why = () => panelMissing(p, d, panelRequest(p, d));
  p.f.chg = { [socks.productId]: { price: '1.2.3' } };
  assert.equal(why(), t('exchange.needPriceOf', { name }));
  p.f.chg = { [socks.productId]: { tax: '1.2.3' } };
  assert.equal(why(), t('exchange.needTaxOf', { name }));
  // The store taxed the socks: a tax typed below its is refused.
  p.cart.data.breakdown.lines.find((y) => y.productId === socks.productId && !y.partOf).tax = [{ rate: 0.0825, amount: 1.58 }];
  p.f.chg = { [socks.productId]: { tax: '1' } };
  assert.equal(why(), t('exchange.lowerTax', { name, amount: money(1.58) }));
  // Typed into the Tax field: it sets the change, and drops the customer's agreement.
  p.f.chg = {};
  const tax = tagged(cards(draw())[1], 'INPUT').find((e) => e.dataset.key === `xt:${socks.productId}`);
  assert.equal(tax.getAttribute('aria-label'), `Tax on ${name}`);
  p.confirm = true;
  tax.listeners.input[0]({ target: { value: '2' } });
  assert.deepEqual(p.f.chg, { [socks.productId]: { tax: '2' } });
  assert.equal(p.confirm, false);
  assert.equal(why(), null);
  done();
});

// What's focused once the page is drawn again: a control found by its data-key gets focus there.
function focusAfter(run) {
  const was = { q: document.querySelector, css: globalThis.CSS };
  globalThis.CSS = { escape: (v) => v }; // for keepFocus, once something has focus
  document.querySelector = (sel) => {
    const k = /^\[data-key="(.+)"\]$/.exec(sel)?.[1], el = k ? draw().all().find((e) => e.dataset?.key === k) : null;
    if (el) el.focus = () => { document.activeElement = el; };
    return el || null;
  };
  try { run(); return document.activeElement; } finally { document.querySelector = was.q; globalThis.CSS = was.css; document.activeElement = null; }
}
const removeOf = (name) => tagged(cards(draw())[1], 'BUTTON').find((e) => e.getAttribute('aria-label') === t('exchange.remove', { name }));

test('the ✕ on a replacement hands focus on to one that stays', async () => {
  const { p, socks } = await exchanging();
  p.f.repl.push({ productId: 'DP0049999999999', name: 'Camp mug', sku: 'NW-0999', quantity: '1' });
  // The first of two: focus goes to the next one's ✕.
  let b = removeOf(socks.name);
  let at = focusAfter(() => { document.activeElement = b; b.listeners.click[0](); });
  assert.deepEqual(p.f.repl.map((y) => y.name), ['Camp mug']);
  assert.equal(at?.dataset.key, 'xr:DP0049999999999');
  // The last one: Going out is gone, and focus goes to the product search.
  b = removeOf('Camp mug');
  at = focusAfter(() => { document.activeElement = b; b.listeners.click[0](); });
  assert.equal(p.f.repl.length, 0);
  assert.equal(cards(draw()).length, 1);
  assert.equal(at?.dataset.key, 'pq');
  done();
});
