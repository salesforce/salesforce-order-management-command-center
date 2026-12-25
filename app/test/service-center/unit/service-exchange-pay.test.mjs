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
// An exchange whose replacements cost more takes the difference on a card, before it's placed (service/exchange.js, through
// om-actions-returns.js), against the sample org: the card step shows once the preview says they owe, a card on file goes
// with every preview, a declined card keeps the replacements' cart, and with no way to take a card it stays blocked. What the
// agent's changes add once it's placed (the raise, service/exchange-raise.js) is taken after, exactly that, on the exchange
// order (raisepay.*), and a declined card for it offers another card and Later, never Undo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from "../../support/fake-dom.mjs";

const dom = installDom();
// The page's toast, which the fake DOM has none of: with it, a submit runs to its end (the order read again) as on the page.
const toastEl = document.createElement('div');
document.querySelector = (sel) => (sel === '#toast' ? toastEl : null);
const { S, hooks, r2 } = await import("../../../public/service-center/ui.js");
const { renderWork, openPanel, approval } = await import("../../../public/service-center/order.js");
const { createDemo } = await import("../../../public/service-center/demo.js");
const { priceReplacements } = await import("../../../public/service-center/exchange.js");
const { raisePay } = await import("../../../public/service-center/exchange-raise.js");
const { payAfterActions } = await import("../../../public/service-center/pay.js");

const tick = () => new Promise((r) => setTimeout(r, 5));
const until = async (f) => { for (let i = 0; i < 300 && !f(); i++) await tick(); };
const ACC = 'DACC00000000001', YEAR = String(new Date().getFullYear() + 2);

async function dearer(over = {}) {
  const demo = createDemo({ latency: false });
  hooks.j = (url, opts) => demo.route(url, opts); hooks.render = () => {}; hooks.go = () => {};
  const svc = await demo.route(`/api/service/customer/${ACC}`);
  const id = svc.orders.find((o) => o.Status === 'Fulfilled').Id;
  const d = { ...(await demo.route(`/api/cs/order/${id}`)), ...over }, l = d.lines.find((x) => x.returnable > 0);
  const socks = (await demo.route(`/api/cs/products?q=socks&store=${d.store.id}&account=${d.order.AccountId}`)).list.find((x) => x.productId);
  S.cust = { id: ACC, svc, err: {} }; S.order = { id: d.order.Id, data: d, error: null }; S.panel = null;
  openPanel('exchange'); const p = S.panel; p.fillId = 'x1';
  Object.assign(p.f, { reason: d.returnReasons[0], qty: { [l.id]: '1' }, repl: [{ productId: socks.productId, name: socks.name, quantity: '40' }] });
  await priceReplacements(d, p);
  await until(() => p.cart?.done || p.cart?.error);
  return { demo, d, p, socks };
}
async function preview() {
  approval('x1').preview();
  await until(() => S.panel.preview || S.panel.error);
  assert.ok(S.panel.preview, `previewed: ${S.panel.error}`);
}
const done = () => Object.assign(S, { cust: null, order: null, panel: null });

test('an exchange that costs more asks for the card before Submit and places the exchange with it', async () => {
  const { d } = await dearer();
  await preview();
  const el = dom.root(); renderWork(el);
  assert.match(el.textContent, /A new card/, 'the card step shows once the preview says they owe');
  assert.match(el.textContent, /Visa - 4242, on this order/);
  const a = approval('x1');
  assert.equal(a.fresh, true, 'the card on file went with the preview: one preview is enough');
  assert.equal(a.blocked, null);
  S.panel.confirm = true;
  approval('x1').submit();
  await until(() => S.panel.result || S.panel.error);
  assert.ok(S.panel.result, `placed: ${S.panel.error}`);
  assert.deepEqual(S.panel.result.paid.on, { label: d.cards[0].label });
  assert.ok(S.panel.result.paid.amount > 0);
  assert.ok(S.panel.result.exchangeOrderId);
  // The result is drawn: the exchange order, and the payment held for it.
  const shown = dom.root();
  renderWork(shown);
  assert.match(shown.textContent, /held on/i, 'the result says the payment was held');
  done();
});

test('a declined card keeps the replacements’ cart and clears the card', async () => {
  const { p } = await dearer();
  await preview();
  Object.assign(p.f.pay, { use: 'new', card: { holder: 'Avery Chen', number: '4000 0000 0000 0002', month: '12', year: YEAR, cvv: '123' } });
  await preview();
  S.panel.confirm = true;
  const cart = p.cart.id;
  approval('x1').submit();
  await until(() => !S.panel.busy && (S.panel.result || S.panel.error));
  assert.match(String(S.panel.error), /declined/i);
  assert.equal(S.panel.cart?.id, cart, 'the cart stays for another card');
  assert.deepEqual([S.panel.f.pay.card.number, S.panel.f.pay.card.cvv], ['', '']);
  done();
});

test('with no way to take a card it’s still blocked, and says why', async () => {
  await dearer({ cards: [], payGateway: false });
  await preview();
  assert.match(String(approval('x1').blocked), /can’t take a card here/);
  done();
});

// ---------- the raise's payment, after it's placed ----------
// dearer(), with the 40 socks' price typed 0.5 over the store's: a raise of 20, put on the exchange order right after it's
// placed. Every action posted is kept in `sent`.
async function raised() {
  const { demo, d, p, socks } = await dearer(), sent = [];
  hooks.j = (url, opts) => { if (opts?.body) sent.push(JSON.parse(opts.body)); return demo.route(url, opts); };
  const unit = p.cart.data.breakdown.lines.find((y) => y.productId === socks.productId && !y.partOf).unit;
  p.f.chg = { [socks.productId]: { price: String(r2(unit + 0.5)) } };
  await preview();
  S.panel.confirm = true;
  approval('x1').submit();
  await until(() => !S.panel.busy && (S.panel.result || S.panel.error));
  assert.ok(S.panel.result, `placed: ${S.panel.error}`);
  return { demo, d, p: S.panel, r: S.panel.result, sent };
}
const draw = () => { const el = dom.root(); renderWork(el); return el; };
const missingOn = async (demo, id) => (await demo.route(`/api/cs/order/${id}`)).money.missing;

test('a raise that leaves money owed is taken after, exactly that, on the exchange order', async () => {
  const { demo, d, p, r, sent } = await raised();
  assert.equal(r.raiseDone.ok, true);
  assert.equal(r.raiseDone.due, 20);
  const el = draw();
  assert.match(el.textContent, /Take the payment · \$20\.00/);
  assert.match(el.textContent, /The exchange order is \$20\.00 short for your changes\./);
  assert.doesNotMatch(el.textContent, /The order is now/, 'not the order’s own words');
  assert.equal(await missingOn(demo, r.exchangeOrderId), 20);
  await payAfterActions(p, S.order.data, raisePay(r, S.order.data)).preview();
  assert.ok(p.pay.preview, `previewed: ${p.pay.error}`);
  p.pay.confirm = true;
  await payAfterActions(p, S.order.data, raisePay(r, S.order.data)).take();
  assert.ok(p.pay.result, `taken: ${p.pay.error}`);
  assert.equal(p.pay.result.amount, 20);
  assert.equal(await missingOn(demo, r.exchangeOrderId), 0);
  const took = sent.find((b) => b.op === 'raisepay.submit');
  assert.deepEqual([took.exchangeOrderId, took.amount, took.use.paymentSummaryId, took.confirm], [r.exchangeOrderId, 20, d.cards[0].paymentSummaryId, true],
    'on the exchange order, with the card on the order it came from');
  assert.deepEqual(sent.filter((b) => b.op.startsWith('pay.')), [], 'never the order’s own Take the payment');
  assert.match(draw().textContent, /\$20\.00 held on/);
  done();
});

test('a declined card for it offers another card and Later, not Undo', async () => {
  const { p, r } = await raised();
  const how = () => raisePay(r, S.order.data);
  payAfterActions(p, S.order.data, how());
  Object.assign(p.pay.f, { use: 'new', card: { holder: 'Avery Chen', number: '4000 0000 0000 0002', month: '12', year: YEAR, cvv: '123' } });
  await payAfterActions(p, S.order.data, how()).preview();
  assert.ok(p.pay.preview, `previewed: ${p.pay.error}`);
  p.pay.confirm = true;
  await payAfterActions(p, S.order.data, how()).take();
  assert.ok(p.pay.declined, `declined: ${p.pay.error}`);
  assert.deepEqual([p.pay.f.card.number, p.pay.f.card.cvv], ['', '']);
  const kept = JSON.stringify({ panel: S.panel, order: S.order });
  assert.ok(!kept.includes('4000 0000 0000 0002') && !kept.includes('4000000000000002'), 'the card number is nowhere on the page');
  const el = draw(), step = el.all().find((e) => e.classList.contains('pay-after'));
  assert.ok(step, 'the payment step is still there');
  const buttons = step.all().filter((e) => e.tagName === 'BUTTON').map((e) => e.textContent);
  assert.deepEqual(buttons, ['Later', 'Try another card']);
  assert.doesNotMatch(step.textContent, /Undo|can’t be undone/, 'no Undo, and no note about it');
  assert.match(el.textContent, /\$20\.00 more is on the exchange order\./);
  done();
});

test('Later, after a declined card for it, says the exchange order stays short, never to take its missing', async () => {
  const { p, r } = await raised();
  const how = () => raisePay(r, S.order.data);
  payAfterActions(p, S.order.data, how());
  Object.assign(p.pay.f, { use: 'new', card: { holder: 'Avery Chen', number: '4000 0000 0000 0002', month: '12', year: YEAR, cvv: '123' } });
  await payAfterActions(p, S.order.data, how()).preview();
  p.pay.confirm = true;
  await payAfterActions(p, S.order.data, how()).take();
  assert.ok(p.pay.declined, `declined: ${p.pay.error}`);
  payAfterActions(p, S.order.data, how()).later();
  assert.equal(p.pay.later, true);
  const text = draw().textContent;
  assert.match(text, /The exchange order stays \$20\.00 short for them/);
  assert.match(text, /take it later with Take the payment on the exchange order/);
  assert.doesNotMatch(text, /Left for later|on its money bar/, 'not the order’s own Later');
  done();
});

