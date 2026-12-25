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
// Take the payment on the order page (service/pay.js): an order action on the money bar for an order that's short, taking
// exactly what's missing on a card on file or a new card, against the sample org. A card's number and CVV leave the form
// once it's been sent, and a declined card keeps the panel open for another.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from "../../support/fake-dom.mjs";

const dom = installDom();
const { S, hooks, unsure } = await import("../../../public/service-center/ui.js");
const { renderWork, openPanel, availableActions, approval } = await import("../../../public/service-center/order.js");
const { createDemo } = await import("../../../public/service-center/demo.js");
const { payForm, payRequest, payMissing } = await import("../../../public/service-center/pay.js");

const tick = () => new Promise((r) => setTimeout(r, 5));
const until = async (f) => { for (let i = 0; i < 200 && !f(); i++) await tick(); };
const ACCOUNTS = ['DACC00000000001', 'DACC00000000002', 'DACC00000000003', 'DACC00000000004', 'DACC00000000005', 'DACC00000000006'];
const YEAR = String(new Date().getFullYear() + 2);

async function setup() {
  const demo = createDemo({ latency: false });
  hooks.j = (url, opts) => demo.route(url, opts);
  hooks.render = () => {};
  hooks.go = () => {};
  const all = [];
  for (const acc of ACCOUNTS) {
    const svc = await demo.route(`/api/service/customer/${acc}`).catch(() => null);
    for (const o of svc?.orders || []) all.push({ acc, svc, d: await demo.route(`/api/cs/order/${o.Id}`) });
  }
  return { demo, all, short: all.find((x) => (x.d.money?.missing ?? 0) > 0.005) };
}
function open({ acc, svc, d }, kind = 'pay') {
  S.cust = { id: acc, svc, err: {} };
  S.order = { id: d.order.Id, data: d, error: null };
  S.panel = null;
  openPanel(kind);
  S.panel.fillId = 'f1';
  return S.panel;
}
async function previewAndSubmit() {
  approval('f1').preview();
  await until(() => S.panel?.preview || S.panel?.error);
  assert.ok(S.panel.preview, `previewed: ${S.panel.error}`);
  S.panel.confirm = true;
  approval('f1').submit();
  await until(() => S.panel && !S.panel.busy && (S.panel.result || S.panel.error));
}
const done = () => Object.assign(S, { cust: null, order: null, panel: null });

test('Take the payment is on the money bar of the short order and off on the others', async () => {
  const { all, short } = await setup();
  assert.ok(short, 'a sample order is short');
  assert.ok(availableActions(short.d).order.includes('pay'));
  const paid = all.filter((x) => !(x.d.money?.missing > 0.005));
  assert.ok(paid.length > 3);
  for (const x of paid) assert.ok(!availableActions(x.d).order.includes('pay'), x.d.order.OrderNumber);
  open(short);
  assert.doesNotThrow(() => renderWork(dom.root()));
  done();
});

test('its request takes exactly what’s missing, on the card picked', async () => {
  const { short: { d } } = await setup();
  const f = payForm(d);
  assert.equal(f.use, `card:${d.cards[0].paymentSummaryId}`, 'the card on the order comes first');
  assert.deepEqual(payRequest(f, d, d.money.missing), { op: 'pay.preview', orderSummaryId: d.order.Id, amount: d.money.missing, use: { paymentSummaryId: d.cards[0].paymentSummaryId } });
  Object.assign(f, { use: 'new', card: { holder: 'Avery Chen', number: '4111 1111 1111 1111', month: '12', year: YEAR, cvv: '123' } });
  const g = d.groups[0];
  assert.deepEqual(payRequest(f, d, 26.4).use, { card: { holder: 'Avery Chen', number: '4111 1111 1111 1111', month: '12', year: YEAR, cvv: '123' },
    billing: { name: g.name, street: g.street, city: g.city, state: g.state, postalCode: g.postalCode, country: g.country } }, 'billed to the ship-to');
  f.billSame = false;
  f.bill = { street: '9 Elm', city: 'Austin', state: 'TX', postalCode: '78701', country: 'US' };
  assert.deepEqual(payRequest(f, d, 26.4).use.billing, f.bill);
});

test('a new card’s empty fields keep Preview off', async () => {
  const { short: { d } } = await setup();
  const f = { ...payForm(d), use: 'new' };
  assert.match(payMissing(f, d), /card/i);
  f.card = { holder: 'Avery Chen', number: '4111 1111 1111 1111', month: '12', year: YEAR, cvv: '123' };
  assert.equal(payMissing(f, d), null);
  f.billSame = false;
  assert.match(payMissing(f, d), /billing/i);
  assert.equal(payMissing({ ...f, use: '' }, d) != null, true, 'no card chosen');
});

test('a declined card keeps the panel open, clears the number and CVV, and says why', async () => {
  const { short } = await setup();
  const p = open(short);
  Object.assign(p.f, { use: 'new', card: { holder: 'Avery Chen', number: '4000 0000 0000 0002', month: '12', year: YEAR, cvv: '123' } });
  await previewAndSubmit();
  assert.equal(S.panel?.kind, 'pay', 'the panel stays open');
  assert.ok(!S.panel.result);
  assert.match(String(S.panel.error), /declined/i);
  assert.deepEqual([S.panel.f.card.number, S.panel.f.card.cvv], ['', '']);
  assert.equal(S.panel.f.card.holder, 'Avery Chen', 'what isn’t secret stays for the next card');
  assert.doesNotThrow(() => renderWork(dom.root()));
  done();
});

test('Submit clears the card from the form', async () => {
  const { short } = await setup();
  const p = open(short);
  Object.assign(p.f, { use: 'new', card: { holder: 'Avery Chen', number: '4111 1111 1111 1111', month: '12', year: YEAR, cvv: '123' } });
  await previewAndSubmit();
  assert.ok(S.panel.result, `submitted: ${S.panel.error}`);
  assert.deepEqual(S.panel.result.on, { last4: '1111' });
  const kept = JSON.stringify({ panel: S.panel, order: S.order });
  assert.ok(!kept.includes('4111 1111 1111 1111') && !kept.includes('4111111111111111'), 'the card number is gone from the page');
  assert.equal(S.order.data.money.missing, 0, 'the order is read again: nothing missing');
  assert.doesNotThrow(() => renderWork(dom.root()));
  done();
});

test('its first step is what’s owed, and the card is chosen in the next', async () => {
  const { short } = await setup();
  open(short);
  const el = dom.root();
  renderWork(el);
  const steps = el.all().filter((e) => e.tagName === 'H4').map((e) => e.textContent);
  assert.match(steps[0], /What’s owed/, steps.join(' | '));
  assert.ok(!/Card/.test(steps[0]), 'the amounts aren’t headed Card');
  done();
});

test('each card choice keeps its focus when the panel redraws', async () => {
  const { short } = await setup();
  open(short);
  const el = dom.root();
  renderWork(el);
  const radios = el.all().filter((e) => e.tagName === 'INPUT' && e.getAttribute('type') === 'radio' && e.getAttribute('name') === 'pay-use');
  assert.ok(radios.length >= 2);
  const keys = radios.map((r) => r.dataset.key);
  assert.ok(keys.every(Boolean), 'each has a data-key (keepFocus finds it again by that)');
  assert.equal(new Set(keys).size, keys.length);
  done();
});

test('the card fields don’t ask the browser to fill in or save a card', async () => {
  const { short } = await setup();
  const p = open(short);
  p.f.use = 'new';
  const el = dom.root();
  renderWork(el);
  const inputs = el.all().filter((e) => e.tagName === 'INPUT' && /^pay:/.test(e.dataset.key || ''));
  assert.ok(inputs.length >= 5);
  for (const i of inputs) assert.equal(i.getAttribute('autocomplete'), 'off', i.dataset.key);
  done();
});

test('a payment whose outcome the gate couldn’t tell is unsure, so it isn’t offered again', () => {
  assert.equal(unsure(Object.assign(new Error('x'), { unsure: true, code: 502 })), true);
  assert.equal(unsure(Object.assign(new Error('Refused'), { code: 422 })), false);
});
